import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight,
  ExternalLink,
  FileSearch,
  LoaderCircle,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { Modal } from "../../components/UI";
import { usePageActive } from "../../lib/api";
import { amount, num, percent } from "../../lib/format";
import {
  companyMarks,
  type AnnualRow,
  type CompanyItem,
  type CompanyView,
} from "./companyEvidenceModel";
import { useCompanyEvidence, useVerification } from "./useCompanyEvidence";
import "./CompanyEvidence.css";

const timestamp = (value: string) => value.slice(0, 16).replace("T", " ");
const disclosureTypes = {
  pending: "披露时未结案",
  filed: "立案披露",
  closed: "结案披露",
  closure: "结案披露",
};
const windowNames = {
  verification: "相关标题检索",
  archive: "个股留档",
  recent: "近期暂存",
  research: "个股研究",
};

function Marks({ view }: { view: CompanyView }) {
  return companyMarks(view).map((mark) => (
    <span key={mark.label} className="company-mark" data-tone={mark.tone}>
      {mark.tone === "risk" && <ShieldAlert size={14} aria-hidden />}
      {mark.tone === "highlight" && <Sparkles size={13} aria-hidden />}
      {mark.label}
    </span>
  ));
}

function profitChange(row: AnnualRow, prior?: AnnualRow) {
  if (
    !prior ||
    prior.year + 1 !== row.year ||
    prior.profit <= 0 ||
    prior.source !== row.source ||
    prior.published_date > row.published_date
  )
    return "—";
  const growth = ((row.profit - prior.profit) / prior.profit) * 100;
  if (growth < 20 && growth >= 19.995 && row.profit < prior.profit * 1.2)
    return "<20%";
  return percent(growth);
}

const sign = (value: number) =>
  value < 0 ? "loss" : value > 0 ? "profit" : "flat";
const money = (value: number) =>
  value !== 0 && Math.abs(value) < 0.005 ? value + " 元" : amount(value);

/** Same zero and scale across calendar years. A missing year has no bar. */
function AnnualRange({ view }: { view: CompanyView }) {
  const { rows, year, state } = view.annual;
  if (!rows.length || state === "unknown" || rows[0].year !== year) return null;
  const high = Math.max(0, ...rows.map((r) => r.profit));
  const low = Math.min(0, ...rows.map((r) => r.profit));
  const range = high - low || 1;
  const baseline = (-low / range) * 100;
  return (
    <div className="company-highlight">
      <div>
        <span>{year} 年归母净利润</span>
        <strong
          data-tone={sign(rows[0].profit)}
          title={num(rows[0].profit, 2) + " 元"}
        >
          {money(rows[0].profit)}
        </strong>
      </div>
      {rows.length > 1 && (
        <div className="company-years" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => year - 4 + i).map((y) => {
            const row = rows.find((r) => r.year === y);
            return (
              <div
                key={y}
                title={y + " 年 · " + (row ? money(row.profit) : "无可比年报")}
              >
                <span>
                  <i style={{ bottom: baseline + "%" }} />
                  {row ? (
                    <b
                      data-tone={sign(row.profit)}
                      style={{
                        bottom:
                          ((Math.min(0, row.profit) - low) / range) * 100 + "%",
                        height: (Math.abs(row.profit) / range) * 100 + "%",
                      }}
                    />
                  ) : (
                    <em>缺</em>
                  )}
                </span>
                <small>{y}</small>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AnnualEvidence({ view }: { view: CompanyView }) {
  const a = view.annual,
    first = a.rows[0];
  return (
    <section className="company-section">
      <div className="company-section-head">
        <h3>历年归母净利润</h3>
        {first?.url ? (
          <a href={first.url} target="_blank" rel="noopener noreferrer">
            东方财富 · 年报 <ExternalLink size={13} />
          </a>
        ) : (
          first && (
            <span>
              {first.source === "fuyao"
                ? "扶摇 · 年度利润表"
                : "东方财富 · 年报"}
            </span>
          )
        )}
      </div>
      {first && (
        <>
          <table className="company-annual" aria-label="归母净利润与披露日期">
            <thead>
              <tr>
                <th>年度</th>
                <th>归母净利润</th>
                <th>同比</th>
                <th>披露日</th>
              </tr>
            </thead>
            <tbody>
              {a.rows.map((row, i) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td
                    className="company-profit"
                    data-tone={sign(row.profit)}
                    title={num(row.profit, 2) + " 元"}
                  >
                    {money(row.profit)}
                  </td>
                  <td>{profitChange(row, a.rows[i + 1])}</td>
                  <td>
                    {row.published_date}
                    {row.updated_date &&
                      row.updated_date !== row.published_date && (
                        <small>更新 {row.updated_date}</small>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="company-source">
            人民币 · {timestamp(first.fetched_at)}{" "}
            取得。上年亏损、为零或缺档时不计算同比。
          </p>
        </>
      )}
      {a.reason && <p>{a.reason}</p>}
    </section>
  );
}

function InvestigationEvidence({ view }: { view: CompanyView }) {
  const filing = view.investigation;
  return (
    <section className="company-section">
      <div className="company-section-head">
        <h3>公司立案披露</h3>
        <span>巨潮资讯</span>
      </div>
      <p>{filing.reason}</p>
      {filing.events.length > 0 && (
        <ul>
          {filing.events.map((row) => (
            <li key={row.announcement_id}>
              <div className="company-source">
                {row.published_date} · {disclosureTypes[row.kind]}
              </div>
              <a href={row.url} target="_blank" rel="noopener noreferrer">
                {row.title} <ExternalLink size={13} />
              </a>
            </li>
          ))}
        </ul>
      )}
      {filing.count > filing.events.length && (
        <p>
          共 {filing.count} 条相关披露，仅列最近 {filing.events.length} 条。
        </p>
      )}
      {filing.windows.length > 0 && (
        <details className="company-coverage">
          <summary>公告查询范围</summary>
          {filing.windows.map((w) => (
            <div key={w.source + w.fetched_at} className="company-source">
              {windowNames[w.source]} · {w.start} 至 {w.end}
              {!w.complete && " · 覆盖不完整"}
              <br />
              取得于 {timestamp(w.fetched_at)}
              {w.source === "verification" &&
                " · “立案”“结案”各查 1 页，每页最多 30 条"}
            </div>
          ))}
        </details>
      )}
      <p className="company-source">
        仅核对标题明确指向本公司的公告。立案不代表已认定违法，未见相关标题也不能排除风险。
      </p>
    </section>
  );
}

function Verification({
  state,
}: {
  state: ReturnType<typeof useVerification>;
}) {
  const { canSubmit, run, busy, task, complete } = state;
  if (complete || state.issue) return null;
  if (busy)
    return (
      <div className="company-wait" role="status">
        <LoaderCircle className="company-spin" size={16} aria-hidden />
        {task?.status === "queued" ? "财报与立案已排队" : "正在核对财报与立案"}
        <span>完成后自动更新</span>
      </div>
    );
  let message = "仅查询这只股票，已核对的资料直接复用。";
  if (task?.status === "paused") message = "任务已暂停，请在任务页处理。";
  else if (task?.status === "partial") message = "仅补核上次未成功的资料。";
  else if (task?.status === "failed")
    message = "上次核对失败，已保留可核验的材料。";
  else if (task?.status === "cancelled") message = "上次核对已取消。";
  else if (!canSubmit) message = "当前无法提交核对。";
  return (
    <div className="company-check">
      <div>
        <b>核对近 5 年年报与近 3 年相关公告</b>
        <p>巨潮标题查“立案”“结案”，各 1 页，每页最多 30 条。</p>
        <p role="status">{message}</p>
      </div>
      {canSubmit && (
        <button type="button" className="btn gold" onClick={run}>
          <FileSearch size={15} />
          {task?.status === "partial"
            ? "补核缺失资料"
            : task
              ? "重新核对"
              : "核对财报与立案"}
        </button>
      )}
    </div>
  );
}

export function CompanyDetails({
  item,
  useDated,
  chooseDated,
}: {
  item: CompanyItem;
  useDated: boolean;
  chooseDated: (value: boolean) => void;
}) {
  const recent = !useDated && item.latest;
  const view = recent || item.dated;
  return (
    <>
      <div className="company-basis">
        {item.latest && (
          <div role="group" aria-label="资料取得时间" className="segmented">
            <button
              type="button"
              aria-pressed={!useDated}
              className={!useDated ? "active" : ""}
              onClick={() => chooseDated(false)}
            >
              最新核对
            </button>
            <button
              type="button"
              aria-pressed={useDated}
              className={useDated ? "active" : ""}
              onClick={() => chooseDated(true)}
            >
              观察日留档
            </button>
          </div>
        )}
        <p>
          {recent && view.fetched_at
            ? item.as_of + " 收盘 · " + timestamp(view.fetched_at) + " 补查"
            : "仅看 " + item.as_of + " 当日结束前已披露且已取得的资料"}
        </p>
      </div>
      <AnnualRange view={view} />
      {companyMarks(view).length > 0 && (
        <div className="company-summary">
          <Marks view={view} />
        </div>
      )}
      {view.risk_reasons.length > 0 && (
        <p className="company-risk">
          <span>
            风险依据为
            {view.risk_reasons
              .map((reason) =>
                reason === "loss_streak"
                  ? "连续 " + view.annual.streak + " 年归母净利润为负"
                  : "公司公告明确披露当时尚未结案",
              )
              .join("、")}
            。
          </span>
        </p>
      )}
      {view.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <AnnualEvidence view={view} />
      <InvestigationEvidence view={view} />
      <details className="company-rules">
        <summary>标识怎么算</summary>
        <p>
          以最近可核验的完整年报为起点。5
          月起缺上一年度年报时不贴业绩标识。按连续盈利或亏损的完整年度计数，最多看五年。零值和缺年都会中断计数。
        </p>
        <p>
          连续三年以上盈利且最近两次归母净利润同比均增长至少
          20%，标业绩突出。连续两年及以上亏损，或公告明确披露当时尚未结案，提示高风险。
        </p>
        <p>
          这些是本地观察规则，不是监管评级或投资建议。结案披露只说明对应公告的进展。
        </p>
      </details>
    </>
  );
}

type TriggerProps = {
  name: string;
  item: CompanyItem | null;
  compact?: boolean;
  loading?: boolean;
  error?: string;
  retry?: () => void;
  state?: ReturnType<typeof useVerification>;
  study?: () => void;
};
export function CompanyTrigger({
  name,
  item,
  compact,
  loading,
  error,
  retry,
  state,
  study,
}: TriggerProps) {
  const [open, setOpen] = useState(false);
  const [dated, setDated] = useState(false);
  const active = usePageActive();
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  const marks = companyMarks(item?.latest ?? item?.dated);
  if (compact && !marks.length) return null;
  const latest = !!item?.latest && marks.length > 0;
  const label = marks.map((m) => m.label).join("、") || "财报与立案";
  const busy = !!state?.busy || (!!loading && !item);
  const secondary =
    marks.slice(1).find((m) => m.tone === "risk" || m.tone === "highlight") ??
    marks[1];
  const accessible =
    name +
    " · " +
    (latest ? "最新核对 · " : "") +
    label +
    (busy ? "，正在核对" : "") +
    "，查看依据与来源";
  const issue = state?.issue || error;
  return (
    <>
      <button
        type="button"
        className="company-trigger"
        data-compact={compact || undefined}
        data-latest={latest || undefined}
        aria-label={accessible}
        title={accessible}
        aria-haspopup="dialog"
        onClick={(e) => {
          e.stopPropagation();
          setDated(false);
          setOpen(true);
        }}
      >
        {marks.length ? (
          <>
            <span className="company-short" data-tone={marks[0].tone}>
              {marks[0].tone === "risk" && (
                <ShieldAlert size={13} aria-hidden />
              )}
              {marks[0].label}
            </span>
            {secondary && (
              <span className="company-extra" data-tone={secondary.tone}>
                {secondary.tone === "highlight" ? (
                  <Sparkles size={13} aria-hidden />
                ) : secondary.tone === "risk" ? (
                  <ShieldAlert size={14} aria-hidden />
                ) : (
                  <FileSearch size={13} aria-hidden />
                )}
                <span>
                  {secondary.tone === "record"
                    ? "结案披露"
                    : secondary.label === "披露时尚未结案"
                      ? "立案披露"
                      : secondary.label}
                </span>
              </span>
            )}
            {latest && <span className="company-when">最新核对</span>}
            <ChevronRight size={12} className="company-next" aria-hidden />
          </>
        ) : (
          <span className="company-short">
            {busy ? (
              <LoaderCircle className="company-spin" size={13} />
            ) : (
              <FileSearch size={13} />
            )}
            {busy
              ? "核对中"
              : state?.task?.status === "failed"
                ? "核对未完成"
                : "财报·立案"}
          </span>
        )}
      </button>
      {open &&
        active &&
        createPortal(
          <Modal title={name + " · 财报与立案"} onClose={() => setOpen(false)}>
            <div className="modal-body company-panel">
              {issue && (
                <div role="alert">
                  {issue}{" "}
                  <button type="button" className="link" onClick={retry}>
                    重新读取
                  </button>
                </div>
              )}
              {!item && loading && <p role="status">正在核对本地资料…</p>}
              {state?.applicable && <Verification state={state} />}
              {item &&
                (!busy ||
                  item.latest ||
                  item.dated.annual.rows.length > 0 ||
                  item.dated.investigation.windows.length > 0) && (
                  <CompanyDetails
                    item={item}
                    useDated={dated}
                    chooseDated={setDated}
                  />
                )}
              {study && (
                <button
                  type="button"
                  className="link company-research"
                  onClick={() => {
                    setOpen(false);
                    study();
                  }}
                >
                  查看个股研究
                </button>
              )}
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}

export default function CompanyEvidence({
  id,
  day,
  snapshot,
  name,
  study,
}: {
  id: string;
  name: string;
  day: string;
  snapshot: string;
  study?: () => void;
}) {
  const read = useCompanyEvidence(day, snapshot, [id]);
  const item = read.at(id);
  const state = useVerification(id, day, snapshot, read, item);
  return (
    <CompanyTrigger
      name={name || id}
      item={item}
      loading={read.loading}
      state={state}
      study={study}
      error={
        read.error ||
        (!item && !read.loading
          ? "证券、观察日或行情版本不符，已隐藏标识。"
          : "")
      }
      retry={read.reload}
    />
  );
}
