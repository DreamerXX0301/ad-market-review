import { useEffect, useRef, type ReactNode } from "react";
import { CalendarDays, RefreshCw } from "lucide-react";
import { ErrorBox, Loading, Status } from "../../components/UI";
import type { Row } from "../../lib/api";
import ClosePlanChoice from "../data/ClosePlanChoice";
import type { AutomaticModel } from "../data/AutomaticReviewSettings";
import type { IntradayPlanModel } from "../data/IntradayAutomationSettings";
import {
  automaticStatusText,
  beijingPlanTime,
} from "../data/automaticReviewPresentation";
import { previewData, previewHint, type DataPanel } from "./centerData";
import { DataRows, Head, Note, Reading } from "./Prototype";
import { Destination, Sheet } from "./DeskControls";
import { NewsPlanCard } from "./DeskNewsPlan";

type Plans = {
  auto: AutomaticModel;
  pulse: IntradayPlanModel;
  selectJob: (id: string) => void;
};
const state = (v?: boolean) => (
  <span className={"tag " + (v === true ? "good" : "")}>
    {v === true ? "已开启" : v === false ? "已关闭" : "未读取"}
  </span>
);
function calendarLine(receipt?: Row) {
  const labels: Record<string, string> = {
    trading: "已核验交易日",
    non_trading: "已核验休市",
    checking: "日历核验中",
    failed: "核验失败，今天不自动重试",
    previous: "仅有 " + (receipt?.date || "之前") + " 回执，今天待核验",
  };
  return (
    "交易日历" +
    (receipt?.today ? " · " + receipt.today : "") +
    " · " +
    (labels[receipt?.state] || "尚无可核验的当日回执")
  );
}
function Existing({
  row,
  selectJob,
}: {
  row?: Row | null;
  selectJob: Plans["selectJob"];
}) {
  if (!row) return <p className="sub">暂无调度检查记录。</p>;
  const id = row.task_id || row.job_id;
  return (
    <div className="vlist">
      <p className="sub">
        {row.date} · {automaticStatusText(row.reason, "尚无执行说明。")}
      </p>
      <div className="spread wrap">
        <span className="meta">
          {row.checked_at ? "检查于 " + beijingPlanTime(row.checked_at) : null}{" "}
          {row.task_status && <Status value={row.task_status} />}
        </span>
        {id && (
          <button type="button" className="link" onClick={() => selectJob(id)}>
            查看已有任务
          </button>
        )}
      </div>
    </div>
  );
}

export function DeskPlans({
  auto: a,
  pulse: p,
  edit,
  open,
  selectJob,
}: Plans & { edit: () => void; open: (v: DataPanel) => void }) {
  const s = a.saved;
  const rows: [string, string, boolean | undefined, string][] = [
    [
      "盘前竞价",
      s?.auction.fixed_time || "—",
      s?.auction.enabled,
      "09:30 截止",
    ],
    [
      "今日竞价发现",
      "关注名单留存后",
      s?.auction_discovery?.enabled,
      !s
        ? "竞价设置待读取"
        : s.auction.enabled
          ? "核对异动和昨日重点股"
          : "自动竞价未开启",
    ],
    [
      "盘中观察",
      p.slots.length ? p.slots.length + " 个时段" : "—",
      p.value?.enabled,
      "独立开关和日历回执",
    ],
    ["午评快照", s?.noon.time || "—", s?.noon.enabled, "11:31 至 12:59"],
    [
      s?.after_close.plan ? "盘后分批更新" : "盘后定时更新",
      s?.after_close.plan ? "15:30 起" : s?.after_close.time || "—",
      s?.after_close.enabled,
      s?.after_close.plan
        ? "17:00 查龙虎榜 · 20:00、20:30、21:00 查异动和公告"
        : "17:00 至 23:59",
    ],
  ];
  return (
    <>
      <div className="leadgrid scope-top">
        <section className="card" data-desk-section="本地自动计划">
          <Head
            title="本地自动计划"
            side={<span className="tag">北京时间</span>}
          >
            <button type="button" className="btn gold" onClick={edit}>
              <CalendarDays size={15} />
              {a.dirty ? "继续编辑计划" : "查看与编辑计划"}
            </button>
          </Head>
          <DataRows
            caption="自动计划"
            sortBy={[
              (r) => r[0],
              (r) => r[1],
              (r) => (r[2] == null ? null : Number(r[2])),
              (r) => r[3],
            ]}
            align={{ 1: "left", 2: "center", 3: "left" }}
            heads={["计划范围", "计划时间", "当前设置", "依赖与窗口"]}
            rows={rows}
            cells={(r) => [r[0], r[1], state(r[2]), r[3]]}
            rowKey={(r) => String(r[0])}
          />
          <div className="footnote">
            盘中观察 · {calendarLine(p.value?.calendar_receipt)}
            。开关显示已保存的设置，任务以实际回执为准。
          </div>
        </section>
        <section className="card pad stack" data-desk-section="执行规则">
          <Reading
            items={[
              [
                "仅当日有效",
                "错过窗口不会跨日补跑。首次初始化和研究手动发起。",
              ],
              [
                "暂停与取消",
                "显式暂停或取消后不会自动继续。失败按各计划的窗口和重试规则处理。",
              ],
              [
                "只由唯一采集服务执行",
                "分批更新在后台运行，核验通过的行情可直接查看。",
              ],
            ]}
          />
          <Destination title="核对任务状态" action={() => open("history")} />
        </section>
      </div>
      {previewData && <Note warm>{previewHint}</Note>}
      {a.result.error && <ErrorBox message={a.result.error} retry={a.reload} />}
      {p.settings.error && (
        <ErrorBox message={p.settings.error} retry={p.settings.reload} />
      )}
      <NewsPlanCard />
      <section className="card" data-desk-section="现有任务">
        <Head title="最近检查与任务">
          <button type="button" className="link" onClick={edit}>
            查看计划与服务
          </button>
        </Head>
        <div className="three padx pb">
          {[
            ["盘前竞价", s?.auction.last_run],
            ["午评快照", s?.last_checks?.noon],
            ["盘后更新", s?.last_checks?.after_close],
          ].map(([name, v]) => (
            <div key={String(name)} className="report-chunk">
              <h3>{String(name)}</h3>
              <Existing row={v as Row | undefined} selectJob={selectJob} />
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

function PlanBox({
  title,
  when,
  children,
}: {
  title: string;
  when: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="report-chunk ui-plan" aria-label={title}>
      <div className="spread wrap">
        <h3>{title}</h3>
        <span className="tag">{when}</span>
      </div>
      {children}
    </section>
  );
}

function PulsePlan({
  model: p,
  focus,
}: {
  model: IntradayPlanModel;
  focus: boolean;
}) {
  const node = useRef<HTMLButtonElement>(null);
  const reload = () => {
    p.setError("");
    p.setNotice("");
    p.settings.reload();
  };
  useEffect(() => {
    if (focus) node.current?.scrollIntoView({ block: "center" });
  }, [focus]);
  return (
    <PlanBox title="盘中观察" when={"独立 " + (p.slots.length || "—") + " 档"}>
      <div className="spread">
        <label className="ui-check">
          <input
            type="checkbox"
            checked={p.value?.enabled ?? false}
            disabled={
              previewData ||
              !p.value ||
              !!p.settings.error ||
              p.settings.loading ||
              p.saving ||
              !p.active
            }
            onChange={p.toggle}
          />
          保存全市场快照
        </label>
        <button
          ref={node}
          type="button"
          className="icon small"
          onClick={reload}
          disabled={p.saving || p.settings.loading}
          aria-label="刷新盘中观察设置"
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="elastic">
        {p.slots.map((r: Row) => (
          <span
            key={r.start}
            className="tag"
            title={
              r.label +
              " · " +
              r.start +
              " 至 " +
              r.end +
              "，" +
              r.create_until +
              " 前创建"
            }
          >
            {r.start}
          </span>
        ))}
      </div>
      <p className="sub">
        此开关单独保存，切换立即生效。每档仅在首分钟内创建，不含竞价、午评、收盘、核心池或关注股采样。
      </p>
      <p className="meta">{calendarLine(p.value?.calendar_receipt)}</p>
      {(p.error || p.settings.error) && (
        <ErrorBox message={p.error || p.settings.error} retry={reload} />
      )}
      {!p.value && !p.settings.loading && !p.settings.error && (
        <Note warm>尚未完整读取盘中计划，暂不可修改。</Note>
      )}
      {(p.saving || p.notice) && (
        <p role="status">{p.saving ? "正在保存…" : p.notice}</p>
      )}
    </PlanBox>
  );
}

export function EditPlans({
  auto: a,
  pulse: p,
  selectJob,
  close,
  history,
  pulseFirst,
}: Plans & { pulseFirst: boolean; close: () => void; history: () => void }) {
  const v = a.value,
    s = a.saved,
    busy = a.pending || p.saving,
    locked = previewData || a.unavailable || busy || !a.active;
  const canSave =
    !previewData &&
    !locked &&
    a.dirty &&
    !a.needsReload &&
    !a.stale &&
    !a.validation &&
    (!v?.auction.enabled || s?.auction.enabled || s?.auction.can_enable);
  const mayReset = !!v && !locked;
  const reset = () => {
    if (!mayReset) return;
    a.setDraft({
      ...v,
      auction: { ...v.auction, enabled: false },
      auction_discovery: v.auction_discovery
        ? { ...v.auction_discovery, enabled: false }
        : undefined,
      noon: { enabled: false, time: "12:05" },
      after_close: { enabled: false, time: "15:30", plan: "split-close-v1" },
    });
    a.setError("");
    a.setNotice("");
  };
  const undo = () => {
    a.setDraft(null);
    a.setNotice("");
    a.setError("");
  };
  return (
    <Sheet
      title="采集计划 · 北京时间"
      close={close}
      busy={busy}
      classes="ui-center desk-data-sheet desk-plan-sheet"
      actions={
        <>
          <button
            type="button"
            className="btn clear"
            disabled={!mayReset}
            onClick={reset}
          >
            恢复默认草稿
          </button>
          <button
            type="button"
            className="btn"
            disabled={!a.dirty || busy}
            onClick={undo}
          >
            放弃修改
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || a.result.loading}
            onClick={a.reload}
          >
            {a.dirty ? "放弃修改并重新读取" : "重新读取"}
          </button>
          <button
            type="button"
            className="btn gold"
            disabled={!canSave}
            onClick={a.save}
          >
            {a.pending ? "保存中…" : "保存计划"}
          </button>
        </>
      }
    >
      {previewData && <Note warm>{previewHint}</Note>}
      {a.result.error && <ErrorBox message={a.result.error} retry={a.reload} />}
      {a.result.loading && !s && <Loading />}
      {!s && !a.result.loading && !a.result.error && (
        <Note warm>竞价、午评或盘后授权信息尚不完整，不能覆盖原设置。</Note>
      )}
      <div className="two">
        <PlanBox
          title="盘前竞价"
          when={(s?.auction.fixed_time || "—") + " · 09:30 截止"}
        >
          <label className="ui-check">
            <input
              type="checkbox"
              disabled={locked || !a.auctionToggleAvailable}
              checked={!!v?.auction.enabled}
              onChange={(e) =>
                a.change("auction", { enabled: e.target.checked })
              }
            />
            竞价终态
          </label>
          {v?.auction_discovery && (
            <label className="ui-check">
              <input
                type="checkbox"
                checked={v.auction_discovery.enabled}
                disabled={
                  locked || (!v.auction.enabled && !v.auction_discovery.enabled)
                }
                onChange={(e) => {
                  if (v.auction_discovery) {
                    a.setDraft({
                      ...v,
                      auction_discovery: {
                        ...v.auction_discovery,
                        enabled: e.target.checked,
                      },
                    });
                    a.setError("");
                    a.setNotice("");
                  }
                }}
              />
              今日竞价发现
            </label>
          )}
          <p className="sub">先留存关注名单，再查找异动并补查昨日重点股。</p>
          <p className="meta">
            采集服务
            {!s?.auction.worker
              ? "待核验"
              : s.auction.worker.alive
                ? "运行中"
                : "未运行"}{" "}
            · 下次执行 {beijingPlanTime(s?.auction.next_run_at, "待核验")}
          </p>
          {s?.auction.reason && (
            <p className="sub">{automaticStatusText(s.auction.reason)}</p>
          )}
          {s?.auction.legacy_configuration && (
            <Note warm>旧设置已停用。重新保存后按每日计划运行。</Note>
          )}
          <Existing row={s?.auction.last_run} selectJob={selectJob} />
        </PlanBox>
        <PulsePlan model={p} focus={pulseFirst} />
        {(["noon", "after_close"] as const).map((k) => {
          const noon = k === "noon",
            name = noon ? "午评" : "盘后",
            min = noon ? "11:31" : "17:00",
            max = noon ? "12:59" : "23:59";
          return (
            <PlanBox
              key={k}
              title={noon ? "午评快照" : "盘后更新"}
              when={v?.[k].plan ? "15:30 – 21:00" : min + " – " + max}
            >
              <label className="ui-check">
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={v?.[k].enabled ?? false}
                  onChange={(e) => a.change(k, { enabled: e.target.checked })}
                />
                {noon ? "自动午评" : "自动盘后更新"}
              </label>
              {!noon && v && (
                <ClosePlanChoice
                  value={v.after_close}
                  saved={s?.after_close}
                  disabled={locked}
                  change={(patch) => a.change("after_close", patch)}
                />
              )}
              {!v?.[k].plan && (
                <label className="ui-field">
                  {name}执行时间
                  <input
                    type="time"
                    step="60"
                    min={min}
                    max={max}
                    required
                    value={v?.[k].time || ""}
                    disabled={locked}
                    onChange={(e) => a.change(k, { time: e.target.value })}
                  />
                </label>
              )}
              {noon && (
                <p className="sub">
                  默认 12:05，13:00 前有效，已有午评任务时沿用原结果。
                </p>
              )}
              <Existing row={s?.last_checks?.[k]} selectJob={selectJob} />
            </PlanBox>
          );
        })}
      </div>
      <Note>
        恢复默认草稿、放弃修改与保存计划只影响竞价、午评和盘后。盘中观察单独保存。已核验交易日且服务运行时才会创建任务。暂停或取消不自动继续。
      </Note>
      {(a.stale || a.needsReload) && (
        <Note warm>设置已变更或保存结果待确认，请重新读取后再操作。</Note>
      )}
      {a.validation && (
        <div role="alert">
          <Note warm>{a.validation}</Note>
        </div>
      )}
      {a.error && <ErrorBox message={a.error} />}
      {a.notice && <p role="status">{a.notice}</p>}
      <div className="spread wrap">
        <span className="meta">
          {a.dirty
            ? "有未保存的修改"
            : s
              ? "服务时间 " + beijingPlanTime(s.now)
              : "设置待读取"}
        </span>
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={history}
        >
          核对任务状态
        </button>
      </div>
    </Sheet>
  );
}
