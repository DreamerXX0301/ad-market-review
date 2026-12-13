import { hosted } from "../../lib/deployment";
import { ArrowRight, ChevronRight, Database, RefreshCw } from "lucide-react";
import { ErrorBox, Loading, Warnings } from "../../components/UI";
import type { Row } from "../../lib/api";
import { dateTime, integer } from "../../lib/format";
import { type DataCenterModel } from "../data/DataCenter";
import { stages, stageHref, type Stage } from "./navigation";
import {
  compared,
  receiptLabel,
  receiptTime,
  slotName,
  type DataPanel,
} from "./centerData";
import { DataRows, Fold, Head, Metrics, Note } from "./Prototype";
import {
  ratio,
  pair,
  receiptQuotes,
  receiptStats,
  slotNotes,
  type QuoteCheck,
} from "./coverageData";
import { DeskQuoteCheck } from "./DeskQuoteCheck";
import { Destination, Sheet } from "./DeskControls";

type Receipt = {
  day: string;
  check: QuoteCheck | null;
  summary: Row | null;
  details: Row | null;
  open: (panel: DataPanel) => void;
  close: () => void;
};
const quantity = (n: unknown, unit: string) =>
  Number.isSafeInteger(n) ? integer(n) + unit : "待核验";
function ReceiptTag({ item }: { item: Row }) {
  return (
    <span
      className={
        "tag " +
        (item.quality === "complete" && item.snapshot_id
          ? "good"
          : item.snapshot_id
            ? "quiet"
            : "amber")
      }
    >
      {receiptLabel(item)}
    </span>
  );
}

export function DeskCoverage({
  day,
  summary,
  details,
  check,
  model: m,
  open,
  loading,
  refresh,
}: Receipt & {
  model: DataCenterModel;
  loading: boolean;
  refresh: () => void;
}) {
  const b = summary?.breadth;
  const slots: Row[] = details?.slots || [];
  const archive = receiptStats(slots);
  const close = slots.find((s) => s.slot === "close"),
    membership = details?.membership;
  const scanned = close?.mainline?.topics_scanned,
    available = close?.mainline?.topics_comparable;
  const related = (key: DataPanel, label: string) => (
    <button type="button" className="link" onClick={() => open(key)}>
      {label}
      <ChevronRight size={13} />
    </button>
  );
  const cells = [
    {
      name: "分时留档",
      value: slots.length ? pair(archive.kept, archive.total) + " 档" : "—",
      rate: ratio(archive.kept, archive.total),
      detail: archive.detail,
      done: archive.whole,
      action: related("times", "档位"),
    },
    {
      name: "涨跌家数",
      value: b ? pair(b.total - b.unknown, b.total) : "—",
      rate: b ? ratio(b.total - b.unknown, b.total) : null,
      detail: b
        ? b.unknown
          ? quantity(b.unknown, " 只无可比涨幅")
          : "留存报价均可比"
        : "暂无当日数据",
      action: related("breadth", "口径"),
    },
    {
      name: "行情对照",
      value: pair(check?.matched, check?.expected),
      rate: ratio(check?.matched, check?.expected),
      detail: check
        ? (check.missing
            ? quantity(check.missing, " 只缺报")
            : "名录内均有报价") +
          (check.outside ? " · " + integer(check.outside) + " 只名录外" : "")
        : "暂无逐股对照",
      action: related("quotes", "详情"),
    },
    {
      name: "主线扫描",
      value: compared(close),
      rate: ratio(available, scanned),
      detail:
        ratio(available, scanned) != null
          ? available === scanned
            ? "所扫题材均可比"
            : quantity(scanned - available, " 个题材不可比")
          : close?.mainline?.reason || "暂无收盘主线",
      action: day ? (
        <a className="link" href={stageHref(day, "close")}>
          查看 <ChevronRight size={13} />
        </a>
      ) : (
        "—"
      ),
    },
    {
      name: "板块成员",
      value: quantity(membership?.count, " 份存档名单"),
      rate: null,
      detail:
        membership?.dates?.length === 1
          ? "采集于 " + membership.dates[0].date
          : "按采集日分列",
      action: related("membership", "日期"),
    },
  ];
  const completeDay =
    m.data?.public_supplement?.target_date === day
      ? m.data.public_supplement
      : null;
  return (
    <>
      <section className="card" data-desk-section="留存范围">
        <Head title="留存范围">
          <div className="row">
            <span className="tag">本机留存 · {day || "尚未发布"}</span>
            <button
              type="button"
              className="icon small"
              aria-label="刷新留存范围"
              disabled={loading || m.result.loading}
              onClick={refresh}
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </Head>
        <Metrics
          rows={[
            ["主行情起点", m.summary.first_date],
            ["主行情截至", m.summary.last_date],
            [
              "指数报价",
              quantity(completeDay?.sector_index_rows, " 个"),
              "同花顺行业与概念",
            ],
            [
              "盘面可比",
              b ? quantity(b.up + b.down + b.flat, " 只") : "—",
              "沪深京涨跌",
            ],
          ]}
        />
        <div className="footnote spread wrap">
          <span>主行情元数据说明日期范围。各来源覆盖分别核对。</span>
          {related("files", "发布文件构成")}
        </div>
      </section>
      <div className="leadgrid scope-top">
        <div className="stack">
          <section className="card" data-desk-section="留档与可比范围">
            <Head title="留档与可比范围">{related("notes", "如何处理")}</Head>
            <DataRows
              caption="来源覆盖与缺口"
              rows={cells}
              heads={["项目", "数量 / 范围", "核对说明", "查看"]}
              align={{ 2: "left", 3: "center" }}
              sortBy={[(r) => r.name, (r) => r.rate, (r) => r.detail, null]}
              rowKey={(r) => r.name}
              cells={(r) => [
                r.name,
                <span className="ui-count">
                  {r.done && <span className="tag good">已完成</span>} {r.value}
                </span>,
                <span className="ui-result">{r.detail}</span>,
                r.action,
              ]}
            />
            <div className="footnote">
              留档只统计已保存的时点。数量按各自范围核对，点击表头按比例排序。
            </div>
          </section>
          {!hosted && (
            <section className="card pad">
              <Destination
                icon={<Database size={18} />}
                title="数据源与模型"
                sub="了解来源能力、接入设置与验证边界。"
                href="#sources"
              />
            </section>
          )}
        </div>
        <section className="card" data-desk-section="交易时点">
          <Head title="交易时点">
            <button
              type="button"
              className="link"
              onClick={() => open("times")}
            >
              全部记录 <ArrowRight size={14} />
            </button>
          </Head>
          <div className="padx pb vlist">
            {!slots.length ? (
              loading ? (
                <Loading />
              ) : (
                <Note>尚无该业务日的留存记录。</Note>
              )
            ) : (
              slots
                .filter((s) =>
                  ["auction", "0935", "noon", "1430", "close"].includes(s.slot),
                )
                .map((s) => (
                  <a
                    className="timejump"
                    key={s.slot}
                    href={stageHref(day, s.slot)}
                  >
                    <span className="dot" />
                    <span className="grow">
                      {slotName(s)}{" "}
                      <small>{receiptTime(s.collected_end_at)}</small>
                    </span>
                    <ReceiptTag item={s} />
                    <ChevronRight size={14} />
                  </a>
                ))
            )}
          </div>
          <div className="footnote">
            按业务日进入复盘。收盘行情时点与主线可知时间分开记。
          </div>
        </section>
      </div>
      <section className="card" data-desk-section="实际覆盖">
        <Head title="实际覆盖">{related("files", "核算发布目录")}</Head>
        <Metrics
          rows={[
            ["行情标的", integer(m.summary.stock_count), "当前数据集"],
            ["日 K 记录", integer(m.summary.row_count), "按实际报价"],
            [
              "本实例已发布文件",
              m.storage.value,
              m.storage.valid ? m.storage.files + " 个文件" : "按需核算",
            ],
            ["当前业务日", day || "—", "各模块分别发布"],
          ]}
        />
        {m.data?.warnings?.length > 0 && (
          <div className="padx pb">
            <Fold title="来源说明与限制" meta={m.data?.warnings.length + " 项"}>
              <Warnings items={m.data?.warnings} />
            </Fold>
          </div>
        )}
      </section>
    </>
  );
}

export function ReceiptSheet({
  panel,
  day,
  details,
  summary,
  check,
  open,
  close,
}: Receipt & { panel: DataPanel }) {
  const b = summary?.breadth;
  const m = details?.membership;
  const title =
    panel === "times"
      ? "各档留存状态"
      : panel === "membership"
        ? "板块名单采集日期"
        : panel === "breadth" || panel === "quotes"
          ? "涨跌家数与行情对照"
          : "如何处理覆盖缺口";
  return (
    <Sheet
      title={title}
      close={close}
      classes="ui-center"
      actions={
        <>
          {panel === "times" && b && (
            <button
              type="button"
              className="btn"
              onClick={() => open("breadth")}
            >
              收盘逐股核对
            </button>
          )}
          {(panel === "quotes" || panel === "breadth") && (
            <button
              type="button"
              className="btn"
              onClick={() => open("identity")}
            >
              上市身份
            </button>
          )}
          <button
            type="button"
            className="btn gold"
            onClick={() => open("gaps")}
          >
            缺口诊断
          </button>
        </>
      }
    >
      <div className="spread">
        <h3>{day || "暂无已发布业务日"}</h3>
        <span className="tag">按实际留存</span>
      </div>
      {panel === "times" ? (
        <>
          <TimeReceipts slots={details?.slots || []} day={day} />
        </>
      ) : panel === "membership" ? (
        <>
          <p>
            行情日 {day} · {quantity(m?.count, " 份成员名单")}
          </p>
          <DataRows<Row>
            caption="按原采集日分列"
            sortBy={[(r) => r.date, (r) => r.count]}
            rows={m?.dates || []}
            heads={["原采集日", "名单数量"]}
            cells={(r) => [r.date, integer(r.count)]}
            rowKey={(r) => r.date}
            empty={
              <Note warm>未留存可核验的当日成员快照，不回填最新名单。</Note>
            }
          />
          <Note>
            {m?.reason ||
              "成员资料按独立采集日核验。指数报价与成分股数量分别记录。"}
          </Note>
          {day && (
            <Destination title="查看行业与概念" href={"#sectors?date=" + day} />
          )}
        </>
      ) : panel === "breadth" || panel === "quotes" ? (
        b ? (
          <>
            <DeskQuoteCheck
              breadth={b}
              check={check}
              quotes={panel === "quotes"}
            />
          </>
        ) : (
          <Note warm>当前业务日的涨跌口径尚未核验。</Note>
        )
      ) : (
        <>
          {!hosted && (
            <Destination
              title="先核对来源和日期"
              sub="主行情起点不保证所有附加来源从当天就有记录。"
              href="#sources"
            />
          )}
          <Destination
            title="指数和成员分开"
            sub="指定日有指数报价时保留点位，成员数量和涨跌停家数缺档单列。"
            action={() => open("membership")}
          />
          <Destination
            title="区分边界与失败"
            sub="按时点核对采集和发布水位。来源最早可取日期之前的缺口单独说明。"
            action={() => open("times")}
          />
          <Destination
            title="先运行本地核验"
            sub="缺口处理需要当前代际的文件、字段和逐日报价证据。"
            action={() => open("datasets")}
          />
        </>
      )}
    </Sheet>
  );
}

export function StorageSheet({
  model: m,
  close,
}: {
  model: DataCenterModel;
  close: () => void;
}) {
  const v = m.storage,
    t = v.retention,
    read = m.inventory;
  const inventory = (m.verifiedInventory?.summary || m.summary)
    .storage_accounting;
  const category = (key: string) =>
    inventory?.categories?.find((r: Row) => r.key === key);
  const reload = () => {
    if (read.errorStatus === 409) m.result.reload();
    read.reload();
  };
  return (
    <Sheet
      title="发布文件构成"
      close={close}
      classes="ui-center"
      actions={
        <button
          type="button"
          className="btn gold"
          disabled={read.loading}
          onClick={reload}
        >
          重新核算发布文件
        </button>
      }
    >
      {read.loading && <Loading />}
      {read.error && <ErrorBox message={read.error} retry={reload} />}
      {read.data && !m.verifiedInventory && (
        <Note warm>所读目录与当前发布代际不一致，请重新核算。</Note>
      )}
      <div className="spread wrap">
        <h3>
          {v.complete === false ? "已计量小计" : "本实例已发布文件"} · {v.value}
        </h3>
        <span className="sub">
          {m.verifiedInventory?.observed_at_ms
            ? dateTime(m.verifiedInventory.observed_at_ms)
            : "按需核算"}
        </span>
      </div>
      {v.complete === false && (
        <Note warm>尚未完整计量，本次只列已核实的文件。</Note>
      )}
      {!read.loading && !read.error && v.reason && (
        <p className="sub">{v.reason}</p>
      )}
      {v.valid && (
        <DataRows
          caption="发布文件"
          sortBy={[
            (r) => r.label,
            (r) => category(r.key)?.logical_bytes,
            (r) => category(r.key)?.file_count,
            (r) => category(r.key)?.logical_bytes,
          ]}
          rows={v.rows}
          heads={["组成", "逻辑大小", "文件数", "占比"]}
          rowKey={(r) => r.key}
          cells={(r) => [
            r.label +
              (r.generations === null ? "" : " · " + r.generations + " 代"),
            <span title={r.size.bytes}>
              {r.size.gb} · {r.size.gib}
            </span>,
            r.files,
            r.percentage,
          ]}
        />
      )}
      <p>主行情存储 · {v.layout}</p>
      {v.objectWrite && (
        <p>
          最近一次构建新增 {v.objectWrite.added.gb}，复用{" "}
          {v.objectWrite.reused.gb}
          。首次转换包含全量成本，不代表每日增长。
        </p>
      )}
      {t && (
        <p>
          活动窗口 {t.activeBegin} 至 {t.activeEnd}，实际报价保留{" "}
          {t.physicalBegin || "待核验"} 至 {t.physicalEnd || "待核验"}。
          {t.protectedSeeds
            ? "递推种子与历史引用独立保护。"
            : "历史引用独立核验。"}
          {t.automaticCollection ? "已按引用回收。" : "自动回收未开启。"}
        </p>
      )}
      <Note>
        只计当前实例发布目录里的普通文件，排除符号链接、临时文件、业务库、原包、工作文件、其他版本与备份。1
        GB 为十亿字节，1 GiB 为 1,073,741,824 字节。
        {v.valid && "合计 " + v.size.bytes + "。"}
        {v.allocated && "文件已分配块量 " + v.allocated.gb + "。"}
        共享文件只计一次，旧版本可能仍被引用，计量值不能视为可清理空间。
      </Note>
      {!!v.omitted.length && <p>本次排除 {v.omitted.join("、")}</p>}
    </Sheet>
  );
}
function TimeReceipts({ slots, day }: { slots: Row[]; day: string }) {
  if (!slots.length) return <Note>尚无该业务日的留存记录。</Note>;
  const archive = receiptStats(slots);
  const byReason = new Map<string, string[]>();
  const rows = slots.map((s, i) => {
    const quotes = receiptQuotes(s);
    const notes = slotNotes(s);
    for (const reason of notes)
      byReason.set(reason, [...(byReason.get(reason) || []), slotName(s)]);
    return { s, i, quotes };
  });
  return (
    <>
      <div className="elastic">
        <span className={"tag " + (archive.whole ? "good" : "")}>
          留档 {pair(archive.kept, archive.total)} 档
        </span>
        <span className="sub">{archive.detail}</span>
      </div>
      <DataRows
        caption="留存范围"
        heads={[
          "档位",
          "档位状态",
          "涨跌可比 / 范围",
          "主线可比 / 扫描",
          "采集截至",
          "主线可知",
        ]}
        rows={rows}
        rowKey={(r) => r.s.slot}
        size={20}
        align={{ 1: "left" }}
        sortBy={[
          (r) => r.i,
          (r) => receiptLabel(r.s),
          (r) => ratio(r.quotes?.valid, r.quotes?.total),
          (r) =>
            ratio(
              r.s.mainline?.topics_comparable,
              r.s.mainline?.topics_scanned,
            ),
          (r) => Date.parse(r.s.collected_end_at),
          (r) => Date.parse(r.s.mainline?.available_at),
        ]}
        cells={({ s, quotes: q }) => [
          stages.includes(s.slot) ? (
            <a className="link" href={stageHref(day, s.slot as Stage)}>
              {slotName(s)}
            </a>
          ) : (
            slotName(s)
          ),
          <ReceiptTag item={s} />,
          q ? <span title={q.scope}>{pair(q.valid, q.total)}</span> : "—",
          compared(s),
          receiptTime(s.collected_end_at),
          <span title={s.mainline?.reason || s.reason}>
            {receiptTime(s.mainline?.available_at)}
          </span>,
        ]}
      />
      {!!byReason.size && (
        <div className="ui-time-reasons">
          {[...byReason].map(([reason, names]) => (
            <div key={reason}>
              <b>{reason}</b>
              <small>{names.join("、")}</small>
            </div>
          ))}
        </div>
      )}
      <p className="sub">
        按北京时间列示。竞价按请求名单、盘中按当档观察、收盘按留存报价统计。主线另按扫描题材核对，竞价不参与。比例列按实际比值排序。
      </p>
    </>
  );
}
