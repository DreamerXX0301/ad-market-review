import { useState } from "react";
import { Settings2 } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { api, useApi } from "../../lib/api";
import { previewData, previewHint } from "./centerData";
import { Sheet } from "./DeskControls";
import { Head, Note } from "./Prototype";
import type { NewsSettings } from "./newsTimeline";

const path = "/settings/automatic-tasks/news";
function serviceState(config: NewsSettings) {
  if (!config.worker_online) return "采集服务离线，来源授权待核验";
  if (config.source_authorized === false) return "当前站点未开启财联社快讯采集";
  if (config.source_authorized !== true)
    return "采集服务在线，尚未确认快讯来源授权";
  if (config.worker_busy) return "来源已授权，采集服务正处理其他任务";
  return "采集服务在线，快讯来源已授权";
}

export function NewsPlanSheet({
  close,
  saved,
}: {
  close: () => void;
  saved: () => void;
}) {
  const settings = useApi<NewsSettings>(path);
  const [edit, set] = useState<{
    enabled: boolean;
    expected_revision: number;
  } | null>(null);
  const [busy, saving] = useState(false);
  const [error, report] = useState("");
  const config = settings.data;
  const enabled = edit?.enabled ?? config?.enabled ?? false;
  const locked =
    previewData || busy || settings.loading || !!settings.error || !config;
  const disabled = locked || !edit || enabled === config?.enabled;
  async function save() {
    if (disabled) return;
    saving(true);
    report("");
    try {
      await api<NewsSettings>(path, {
        method: "PUT",
        body: JSON.stringify(edit),
      });
      saved();
      close();
    } catch (e) {
      if ((e as { status?: number }).status === 409) {
        set(null);
        settings.reload();
        report("其他页面已更新设置，已重新读取。请核对后再保存。");
      } else report((e as Error).message || "保存失败，请重试。");
    } finally {
      saving(false);
    }
  }
  return (
    <Sheet
      title="快讯采集设置"
      close={close}
      busy={busy}
      wide={false}
      actions={
        <button
          type="button"
          className="btn gold"
          disabled={disabled}
          onClick={save}
        >
          {busy ? "保存中…" : "保存设置"}
        </button>
      }
    >
      {settings.error ? (
        <ErrorBox message={settings.error} retry={settings.reload} />
      ) : !config ? (
        <Loading />
      ) : (
        <>
          <div className="spread wrap">
            <label className="ui-check">
              <input
                type="checkbox"
                checked={enabled}
                disabled={locked}
                onChange={(e) =>
                  set({
                    enabled: e.target.checked,
                    expected_revision: config.revision,
                  })
                }
              />
              滚动收录快讯
            </label>
            <span className="meta">北京时间</span>
          </div>
          <p className="sub">
            开启后，采集服务会在空闲时按时段检查。关机或休眠期间暂停，恢复后先收最新消息，再从近到远补最近
            7 天的缺口。
          </p>
          <div className="vlist">
            {[
              ["盘中", "每 5 分钟", "09:30–11:30、13:00–15:00"],
              [
                "盘前、午间、盘后",
                "每 15 分钟",
                "07:00–09:30、11:30–13:00、15:00–22:00",
              ],
              ["夜间、休市及交易日待核验", "每 60 分钟", "周末与长假也会检查"],
            ].map(([when, interval, detail]) => (
              <div key={when}>
                <div className="spread wrap">
                  <b>{when}</b>
                  <span className="tag">{interval}</span>
                </div>
                <p className="meta">{detail}</p>
              </div>
            ))}
          </div>
          <Note warm={config.source_authorized !== true}>
            {serviceState(config)}。
            {config.source_authorized !== true &&
              "只有采集服务获得来源授权后才会收录。"}
            保存设置不会立即取数。
          </Note>
          <p className="meta">
            原有三档简报与事件日历沿用各自的授权。关闭滚动收录后，已留存内容仍可查看，错过的简报不会补造。快讯保留
            30 个自然日。
          </p>
        </>
      )}
      {previewData && <Note warm>{previewHint}</Note>}
      {error && (
        <p role="alert" className="warn">
          {error}
        </p>
      )}
    </Sheet>
  );
}

export function NewsPlanCard() {
  const { data, error, reload } = useApi<NewsSettings>(path);
  const [editing, open] = useState(false);
  return (
    <section className="card" data-desk-section="快讯采集计划">
      <Head
        title="滚动收录快讯"
        side={
          data &&
          !error && (
            <span className={"tag " + (data.enabled ? "good" : "")}>
              {data.enabled ? "已开启" : "已关闭"}
            </span>
          )
        }
      >
        <button type="button" className="btn small" onClick={() => open(true)}>
          <Settings2 size={15} />
          采集设置
        </button>
      </Head>
      {error ? (
        <ErrorBox message={error} retry={reload} />
      ) : data ? (
        <div className="padx pb vlist">
          <p>
            盘中每 5 分钟，盘前、午间和盘后每 15
            分钟，夜间与休市每小时。启动时自动续收最近 7 天内缺少的快讯。
          </p>
          <p className="meta">
            {serviceState(data)}。仅续收快讯，错过的行情任务和简报不会补跑。
          </p>
        </div>
      ) : (
        <Loading />
      )}
      {editing && <NewsPlanSheet close={() => open(false)} saved={reload} />}
    </section>
  );
}
