import { hosted } from "../../lib/deployment";
import { RefreshCw } from "lucide-react";
import { integer } from "../../lib/format";
import { ErrorBox, Status } from "../../components/UI";
import type { DataCenterModel } from "../data/DataCenter";
import { SectorBatchNote } from "../data/SectorBatchNote";
import { previewData, type DataPanel } from "./centerData";
import { SupplementDetails } from "./SupplementDetails";
import { Destination } from "./DeskControls";
import { Fold, Metrics, Note } from "./Prototype";
import { pair } from "./coverageData";

type Start = "initialise" | "increment" | "market_supplement" | "sector_charts";
type Props = {
  model: DataCenterModel;
  tool: "init" | "delta" | "extra";
  open: (p: DataPanel) => void;
  selectJob: (id: string, follow?: boolean) => void;
};

export function blockedSync(m: DataCenterModel, key: Start) {
  const { initialization: init, sectorInitialization: sector } = m;
  if (
    previewData ||
    !m.active ||
    m.result.loading ||
    m.result.error ||
    !m.data ||
    m.busy ||
    m.running ||
    m.needsSource ||
    !!m.history.error ||
    (m.history.loading && !m.history.data)
  )
    return true;
  if (key === "initialise")
    return !init.canInitialize || !m.initializationWindow.known;
  if (!init.mainPublished) return true;
  if (key === "market_supplement")
    return m.supplementComplete?.completed === true;
  if (key === "increment")
    return (
      !m.incrementWindow.allowed ||
      !!m.syncWindow.error ||
      m.incrementComplete?.completed === true
    );
  return (
    !sector.canInitialize ||
    !m.sectorStatus.catalog ||
    !m.sectorStatus.targetDate
  );
}

export function DeskSync({ model: m, tool, open, selectJob }: Props) {
  const refresh = () => {
    m.result.reload();
    m.history.reload();
    m.syncWindow.reload();
  };
  const {
    initialization: init,
    initializationWindow: range,
    syncConfiguration: source,
    sectorInitialization: sector,
    sectorStatus: scope,
    sectorCounts: counts,
    incrementWindow: delta,
    lastIncrement: last,
  } = m;
  const supplement = m.data?.public_supplement;
  const currentSupplement =
    !!m.supplementCoverage.date &&
    m.supplementCoverage.date ===
      (m.data?.business_date || m.summary.last_date);
  const launch = async (key: Start) => {
    if (blockedSync(m, key)) return;
    const id = await m.start(key);
    if (id) selectJob(id, true);
  };
  const run = (key: Start, label: string) => (
    <button
      type="button"
      className="btn gold"
      disabled={blockedSync(m, key)}
      onClick={() => launch(key)}
    >
      {m.busy === key ? "提交中…" : label}
    </button>
  );
  const phase = (number: string, title: string, sub: string) => (
    <div className="ui-step">
      <span className="tag">{number}</span>
      <div>
        <h3>{title}</h3>
        <p className="sub">{sub}</p>
      </div>
    </div>
  );
  return (
    <>
      <div className="spread wrap">
        <span>
          {source?.name || "行情来源"} ·{" "}
          {source?.ready
            ? "已配置，权限按阶段核验"
            : source?.reason || "待读取"}
        </span>
        <div className="elastic">
          {!hosted && (
            <a className="btn small" href="#sources">
              配置数据源
            </a>
          )}
          <button
            className="btn small"
            type="button"
            onClick={refresh}
            disabled={m.result.loading || !!m.busy}
          >
            <RefreshCw size={14} />
            重新读取
          </button>
        </div>
      </div>
      {m.result.error && <ErrorBox message={m.result.error} retry={refresh} />}
      {m.history.error && (
        <ErrorBox message={m.history.error} retry={refresh} />
      )}
      {tool === "delta" && m.syncWindow.error && (
        <ErrorBox message={m.syncWindow.error} retry={refresh} />
      )}
      {m.running && (
        <Destination
          title="查看当前运行链"
          sub="任务运行或等待衔接时不能重复提交。"
          action={() => open("history")}
        />
      )}
      {tool === "init" ? (
        <>
          <div className="report-chunk ui-plan">
            <div className="spread wrap">
              <h3>
                {range.known ? "新建目标 · " + range.label : "初始化窗口待核验"}
              </h3>
              {run("initialise", init.label)}
            </div>
            <p>{init.reason}</p>
            {init.mainPublished && (
              <p className="sub">
                主行情已发布范围 {m.summary.first_date || "起点待核"} 至{" "}
                {m.summary.last_date || "终点待核"}
                。后续环节有缺口时请使用独立补齐。
              </p>
            )}
            <p className="sub">{range.notice}</p>
            <SectorBatchNote report={m.data?.sector_charts} />
            <div className="two">
              {phase(
                "1",
                "主行情",
                "先核对交易日历、股票和指数窗口。周月 K 在本地生成。",
              )}
              {phase(
                "2",
                "题材目录",
                "按来源代码验收目录和新增分类，保留已登记的分类。",
              )}
              {phase(
                "3",
                "全库板块图",
                "按已冻结的历史窗口验收全库。完成后不再开放整库初始化。",
              )}
              {phase(
                "4",
                "盘面补充",
                "逐日核对涨跌停池、行业、概念和附加来源。补充与主行情分别验收。",
              )}
            </div>
          </div>
          <Destination
            title="日常更新 · 盘后更新"
            action={() => open("delta")}
          />
          {init.mainPublished && (
            <Destination
              title="查看盘面与板块补齐范围"
              action={() => open("extra")}
            />
          )}
        </>
      ) : tool === "delta" ? (
        <>
          <div className="report-chunk ui-plan">
            <div className="spread wrap">
              <h3>
                手动窗口 · 北京时间 {delta.cutoff || "待核验"}
                {delta.cutoff ? " 起" : ""}
              </h3>
              {run("increment", m.incrementComplete?.label || delta.label)}
            </div>
            <p>
              {!init.mainPublished
                ? "主行情发布后可用。"
                : m.syncWindow.error
                  ? "服务时钟待读取，暂不能提交。"
                  : m.incrementComplete?.completed
                    ? m.incrementComplete.reason ||
                      "已有本日主行情回执，后续环节请在任务历史中核对。"
                    : m.needsSource
                      ? "请先配置并启用可用的行情来源。"
                      : delta.reason}
            </p>
            <p className="sub">
              {m.afterClose
                ? m.afterClose.enabled
                  ? m.afterClose.plan
                    ? "15:30 起分批核验，21:00 最后一查"
                    : "自动执行 " + m.afterClose.time
                  : "自动盘后已关闭"
                : "自动计划待读取"}{" "}
              ·
              已授权的旧任务沿用原范围，新的板块增量只请求已验收尾部之后缺少的交易日。
            </p>
            <SectorBatchNote report={m.data?.sector_charts} />
            <div className="two">
              {phase(
                "1",
                "核对更新范围",
                "不确定是否接收时先重读请求状态，不能重复提交。",
              )}
              {phase(
                "2",
                "只补尾部缺口",
                "板块只追加验收尾部，盘面只补目标交易日。中间事件日和历史缺口需另查。",
              )}
              {phase(
                "3",
                "查看阶段",
                "主行情、题材、板块图、盘面补充各有进度和缺口。",
              )}
              {phase(
                "4",
                "继续看盘",
                "本机更新在后台运行，行情可用时自动更新相关内容。历史日期和编辑位置保留。",
              )}
            </div>
          </div>
          {last ? (
            <Fold title="最近发布的盘后增量范围" expanded>
              <p>
                追加 {integer(last.appended_count)} 个交易日{" "}
                {last.first_appended &&
                  last.first_appended + " → " + last.last_appended}
                。
              </p>
              <p>
                当次盘面补充目标日{" "}
                {last.automatic_event_targets?.join("、") || "待核验"}。
              </p>
              {last.event_dates_not_checked_count > 0 && (
                <Note warm>
                  当次未核验的中间事件日{" "}
                  {last.event_dates_not_checked?.join("、")}
                  {last.event_dates_not_checked_count >
                  last.event_dates_not_checked?.length
                    ? "…"
                    : ""}
                  。后续是否补齐以当前数据覆盖为准。
                </Note>
              )}
            </Fold>
          ) : (
            <Note>尚无已核验的增量发布记录。</Note>
          )}
          <Destination
            title="查看任务阶段与历史"
            action={() => open("history")}
          />
          {init.mainPublished && (
            <Destination
              title="核对独立补齐范围"
              action={() => open("extra")}
            />
          )}
        </>
      ) : (
        <>
          <div className="report-chunk ui-plan">
            <div className="spread wrap">
              <h3>盘面补充</h3>
              {run(
                "market_supplement",
                m.supplementComplete?.completed
                  ? "本次范围已有完成回执"
                  : "联网补齐盘面数据",
              )}
            </div>
            <p>
              {!init.mainPublished
                ? "待主行情发布。"
                : !currentSupplement
                  ? supplement?.failure_reason ||
                    "当前业务日尚无可核验的补充档案。"
                  : m.supplementComplete?.completed &&
                      m.supplementCoverage.missing
                    ? "已有补充任务完成回执，仍有项目未能核验。请查看各项留档与缺口处理计划。"
                    : m.supplementComplete?.reason ||
                      (m.supplementCoverage.missing
                        ? "部分日期或项目待核验，详见下方覆盖明细。"
                        : "各项覆盖以本次留档为准，已验收批次会复用。")}
            </p>
            <p className="sub">
              补当前行情日封板、龙虎榜、行业与概念日行情，以及近一年涨跌停来源池。历史成员与历史龙虎榜另行核验。
            </p>
            {m.supplementCoverage.date && (
              <Fold
                title={
                  currentSupplement
                    ? "实际补充范围与限制"
                    : "上次留档 · 不代表当前业务日"
                }
                meta={m.supplementCoverage.date}
                expanded={currentSupplement && !!m.supplementCoverage.missing}
              >
                <SupplementDetails data={supplement} />
              </Fold>
            )}
            {init.mainPublished && (
              <Destination
                title="查看涨跌停缺口日期与处理计划"
                sub="按最近本地核验报告列出批次，查看不会提交任务。"
                action={() => open("repair")}
              />
            )}
          </div>
          <div className="report-chunk ui-plan">
            <div className="spread wrap">
              <h3>行业与概念历史 K 线</h3>
              {run("sector_charts", sector.label)}
            </div>
            <p>
              {m.sectorActive
                ? m.sectorIncrement
                  ? "尾部增量中"
                  : "首次核验中"
                : sector.reason}
            </p>
            <p className="sub">
              观察日 {scope.targetDate || "待确认"} · 目录{" "}
              {integer(scope.catalog)} 个。近五年日 K 按获取日滚动，周月 K
              本地生成。历史首日边界缺口不计作失败。
            </p>
            <SectorBatchNote report={m.data?.sector_charts} />
            <Metrics
              inset
              rows={[
                ["可用板块", pair(counts.available, m.sectorTotal)],
                ["历史窗口完整", integer(counts.complete)],
                ["历史窗口有缺项", integer(counts.partial)],
                ["采集失败", integer(counts.failed)],
              ]}
            />
            {sector.initialized ? (
              <Note>
                首次整库已完成
                {sector.initializedDate ? " · " + sector.initializedDate : ""}
                ，后续使用盘后增量。整库初始化和重试均已关闭。
              </Note>
            ) : !sector.known ? (
              <Note warm>未读取到整库初始化状态，请重新读取后再操作。</Note>
            ) : (
              <Note>
                已有安装可单独补齐，不重新初始化主行情。首次整库可能需要 20
                分钟以上。
              </Note>
            )}
            {m.latestSectorId && (
              <Destination
                title={m.sectorActive ? "查看运行进度" : "查看最近核验记录"}
                action={() => selectJob(m.latestSectorId)}
                end={
                  <Status
                    value={
                      m.liveSectorJob?.display_status || m.liveSectorJob?.status
                    }
                  />
                }
              />
            )}
          </div>
          <Destination
            title="指定板块"
            sub="先核对来源代码、观察日与窗口。读图只用缓存，按需手动加载。"
            href={
              "#sectors" + (scope.targetDate ? "?date=" + scope.targetDate : "")
            }
          />
        </>
      )}
    </>
  );
}
