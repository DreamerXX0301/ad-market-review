/** 11-operations and 29-admin. Resolve coverage against the installation's
 * published business day, independently of historical market navigation. */
import { useEffect, useState } from "react";
import {
  CalendarDays,
  Database,
  History,
  ListChecks,
  RefreshCw,
  Search,
} from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import { linkedTaskId, type DataCenterModel } from "../data/DataCenter";
import { DataConfigurationAccess } from "../data/DataConfigurationAccess";
import { useAutomaticSettings } from "../data/AutomaticReviewSettings";
import { useIntradayPlan } from "../data/IntradayAutomationSettings";
import { useDataCoverage } from "../data/CoveragePanel";
import { verifiedQuoteCheck } from "./coverageData";
import { boundSummary } from "./deskData";
import {
  tools,
  verifiedReceipts,
  previewData,
  previewHint,
  type DataPanel,
  type DeskTab,
  type DataTool,
} from "./centerData";
import { DeskCoverage, ReceiptSheet, StorageSheet } from "./DeskCoverage";
import { DataSets, DataAudit } from "./DeskDataAudit";
import { DeskJobs } from "./DeskJobs";
import { DeskPlans, EditPlans } from "./DeskPlans";
import { DeskSync } from "./DeskSync";
import { StockPreparation } from "../data/StockPreparation";
import { Paths, Seg, Title, Note } from "./Prototype";
import { Pills, Sheet } from "./DeskControls";
import "./DeskData.css";
import "./DeskDataEvidence.css";

const navigation = [
  ["plan", "自动计划", <CalendarDays size={15} />],
  ["init", "首次初始化", <Database size={15} />],
  ["delta", "盘后更新", <RefreshCw size={15} />],
  ["extra", "独立补齐", <Database size={15} />],
  ["gaps", "缺口诊断", <Search size={15} />],
  ["identity", "上市身份", <ListChecks size={15} />],
  ["history", "任务历史", <History size={15} />],
] as const;

function linkedSection() {
  if (typeof location === "undefined" || !location.hash.startsWith("#data?"))
    return "";
  return new URLSearchParams(location.hash.split("?")[1]).get("section") || "";
}

export default function DeskData({ model: m }: { model: DataCenterModel }) {
  const [tab, setTab] = useState<DeskTab>("coverage");
  const [panel, show] = useState<DataPanel | null>(null);
  const [enterPulse, focusPulse] = useState(false);
  const [taskOpen, expand] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const day = m.data?.business_date || m.summary.last_date || "";
  const read = !!(m.active && day && m.storageSnapshot && tab === "coverage");
  const scope = useApi<Row>(
    read ? "/market/desk/coverage?date=" + encodeURIComponent(day) : null,
  );
  const sym = useApi<Row>(
    read
      ? "/market/desk/summary?date=" + encodeURIComponent(day) + "&explain=true"
      : null,
  );
  const bound = boundSummary(sym.data, day);
  const summary =
    bound && bound.snapshot_id === m.storageSnapshot ? bound : null;
  const check = verifiedQuoteCheck(summary, day, m.storageSnapshot);
  const details = verifiedReceipts(scope.data, day, m.storageSnapshot);
  const close = () => {
    show(null);
    m.setStorageExpanded(false);
    focusPulse(false);
    audit.setOpened(null);
  };
  const selectJob = (id: string, follow = false) => {
    close();
    m.setFollowChain(follow);
    m.setSelectedId(id);
    setTab("jobs");
    expand(true);
  };
  const onTask = (task: Row) => {
    selectJob(task.task_id || task.job_id);
    m.history.reload();
    m.result.reload();
  };
  const auto = useAutomaticSettings({
    onSelectTask: selectJob,
    onAfterCloseSaved: m.setAfterClose,
  });
  const pulse = useIntradayPlan();
  const audit = useDataCoverage({
    summaryForEvidence: true,
    datasets: m.data?.datasets || [],
    audit: m.data?.coverage_check,
    loading: m.result.loading,
    disabled:
      previewData ||
      !!m.busy ||
      savingIdentity ||
      m.running ||
      !m.active ||
      !!m.result.error,
    remoteConfigured: !m.needsSource,
    onReload: m.result.reload,
    onTask,
  });
  function open(key: DataPanel) {
    if (savingIdentity || m.busy || audit.busy) return;
    m.setError("");
    m.setStorageExpanded(key === "files");
    if (key === "gaps" || key === "identity" || key === "repair")
      audit.open({
        module:
          key === "gaps"
            ? "quote_gaps"
            : key === "identity"
              ? "security_identity"
              : "repair",
      });
    else if (key !== "details") audit.setOpened(null);
    show(key);
  }
  useEffect(() => {
    if (!m.active) return;
    const follow = () => {
      const part = linkedSection(),
        task = linkedTaskId();
      if (task) selectJob(task);
      else if (part === "stock-tape" && !previewData) {
        close();
        setTab("stock-tape");
      } else if (part === "automatic" || part === "intraday-automatic") {
        setTab("plans");
        focusPulse(part === "intraday-automatic");
        open("plan");
      } else if (tools.some(([k]) => part === k)) open(part as DataTool);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [m.active]);
  useEffect(() => {
    if (m.initialTaskId) {
      setTab("jobs");
      expand(true);
    }
  }, [m.initialTaskId]);
  const refresh = () => {
    m.result.reload();
    scope.reload();
    sym.reload();
  };
  const openPlans = () => {
    close();
    open("plan");
  };
  const tool = tools.find(([id]) => id === panel);
  const receipt = { day, summary, details, check, open, close };
  const mismatch =
    (scope.data && !details) ||
    (sym.data && !summary) ||
    (sym.data?.quote_check != null && !check);
  const jobs = (
    <DeskJobs
      model={m}
      expand={expand}
      taskOpen={taskOpen}
      selectJob={selectJob}
    />
  );
  const management = (
    <div className="data-center-tools">
      <Paths label="管理工具" items={navigation} open={open} />
      <DataConfigurationAccess />
    </div>
  );
  return (
    <div className="ui-view ui-center" data-ui-page="data">
      <Title
        title="数据中心"
        sub="查看数据能支持哪些判断，以及哪些材料仍有缺口。"
      >
        <Seg
          label="数据中心视图"
          items={[
            ["coverage", "数据覆盖"],
            ...(previewData ? [] : [["stock-tape", "个股图表"] as const]),
            ["jobs", "任务记录"],
            ["plans", "自动计划"],
          ]}
          value={tab}
          onChange={setTab}
        />
      </Title>
      <div className="stack">
        {tab !== "stock-tape" && management}
        {m.result.error && (
          <ErrorBox message={m.result.error} retry={m.result.reload} />
        )}
        {m.error && !panel && <ErrorBox message={m.error} />}
        {tab === "coverage" ? (
          <>
            {m.result.loading && !m.data ? (
              <Loading />
            ) : (
              <>
                {(scope.error || sym.error || mismatch) && (
                  <ErrorBox
                    message={
                      scope.error ||
                      sym.error ||
                      "行情日期或版本有变化，请刷新后重新核对。"
                    }
                    retry={refresh}
                  />
                )}
                <DeskCoverage
                  {...receipt}
                  model={m}
                  loading={scope.loading || sym.loading}
                  refresh={refresh}
                />
                <DataSets model={audit} open={open} />
              </>
            )}
          </>
        ) : tab === "stock-tape" && !previewData ? (
          <>
            <StockPreparation selectJob={selectJob} />
            {management}
          </>
        ) : tab === "jobs" ? (
          jobs
        ) : (
          <DeskPlans
            auto={auto}
            pulse={pulse}
            edit={openPlans}
            open={open}
            selectJob={selectJob}
          />
        )}
      </div>
      {panel === "plan" && (
        <EditPlans
          auto={auto}
          pulse={pulse}
          close={close}
          pulseFirst={enterPulse}
          history={() => {
            close();
            setTab("jobs");
          }}
          selectJob={selectJob}
        />
      )}
      {panel === "files" && <StorageSheet model={m} close={close} />}
      {panel &&
        !tool &&
        ["times", "breadth", "quotes", "notes", "membership"].includes(
          panel,
        ) && <ReceiptSheet {...receipt} panel={panel} />}
      {panel && ["datasets", "details", "repair"].includes(panel) && (
        <Sheet
          title={
            panel === "repair"
              ? "缺口与补拉计划"
              : panel === "datasets"
                ? "实际覆盖与本地核验"
                : audit.opened?.name || "核验详情"
          }
          classes="ui-center desk-data-sheet"
          close={close}
          busy={audit.busy || savingIdentity}
        >
          {panel === "datasets" ? (
            <DataSets model={audit} open={open} />
          ) : (
            <DataAudit
              model={audit}
              open={open}
              panel={panel}
              onSaving={setSavingIdentity}
            />
          )}
        </Sheet>
      )}
      {tool && (
        <Sheet
          title="数据任务与核验"
          close={close}
          busy={!!m.busy || audit.busy || savingIdentity}
          classes="ui-center desk-data-sheet desk-task-sheet"
          actions={
            <button
              type="button"
              className="btn"
              onClick={openPlans}
              disabled={!!m.busy || audit.busy || savingIdentity}
            >
              <CalendarDays size={15} /> 自动计划
            </button>
          }
        >
          <fieldset
            className="desk-task-nav"
            disabled={!!m.busy || audit.busy || savingIdentity}
          >
            <Pills
              label="任务场景"
              items={tools}
              value={tool[0]}
              change={open}
            />
          </fieldset>
          <div key={tool[0]} className="stack desk-task-body">
            <div className="spread">
              <h3>{tool[1]}</h3>
              <span className="tag">
                {day
                  ? "发布业务日 " + day
                  : m.result.loading
                    ? "业务日读取中"
                    : "尚无发布业务日"}
              </span>
            </div>
            {previewData && <Note warm>{previewHint}</Note>}
            {m.error && <ErrorBox message={m.error} />}
            {tool[0] === "history" ? (
              jobs
            ) : tool[0] === "gaps" || tool[0] === "identity" ? (
              <DataAudit
                panel={tool[0]}
                model={audit}
                open={open}
                onSaving={setSavingIdentity}
              />
            ) : (
              <DeskSync
                key={tool[0]}
                tool={tool[0]}
                model={m}
                open={open}
                selectJob={selectJob}
              />
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}
