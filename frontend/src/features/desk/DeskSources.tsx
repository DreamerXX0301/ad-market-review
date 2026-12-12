/** 29-admin. Capability results, enablement and the existence of a saved
 * credential are separate facts; viewing a tab must not issue a probe. */
import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  Database,
  Eye,
  EyeOff,
  Layers3,
  ListOrdered,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { ErrorBox, Loading, Warnings } from "../../components/UI";
import type { Row } from "../../lib/api";
import { dateTime } from "../../lib/format";
import {
  capabilityState,
  capabilityStateLabels,
  sourceSetup,
} from "../sources/sourcePresentation";
import type { SourceModel, SourceForm } from "../sources/Sources";
import { supplementCoverageView } from "../data/dataPresentation";
import {
  capabilityFor,
  feedLabels,
  matchedFeeds,
  previewSources,
  sourceId,
  sourceRole,
  sourceStates,
  sourceTitle,
} from "./sourceData";
import { Field, Drawer, Pills, Sheet } from "./DeskControls";
import { DataRows, Fold, Metrics, Note, Title } from "./Prototype";
import "./DeskSources.css";

export function DeskSources({
  tab,
  change,
  children,
}: {
  tab: "market" | "ai";
  change: (v: "market" | "ai") => void;
  children: ReactNode;
}) {
  return (
    <div className="ui-view ui-sources" data-ui-page="sources">
      <Title
        title="数据源与模型"
        sub="先确认来源能提供什么，再配置与验证。打开本页不会主动调用来源。"
      >
        <a className="btn" href="#data">
          核对数据覆盖 <ArrowRight size={15} />
        </a>
      </Title>
      <div className="ui-source-body">
        <div>
          <Pills
            label="来源类型"
            items={[
              ["market", "行情数据源"],
              ["ai", "AI 模型"],
            ]}
            value={tab}
            change={change}
          />
        </div>
        {children}
      </div>
    </div>
  );
}

export function Credential({
  id,
  value,
  change,
  configured,
  locked = false,
}: {
  id: string;
  value: string;
  change: (v: string) => void;
  configured: boolean;
  locked?: boolean;
}) {
  const [show, toggle] = useState(false);
  return (
    <div className="ui-field">
      <div className="spread">
        <label htmlFor={id}>API Key</label>
        <span className="tag">{configured ? "已配置" : "待配置"}</span>
      </div>
      <div className="ui-source-key">
        <input
          id={id}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={locked || previewSources}
          type={show ? "text" : "password"}
          value={value}
          placeholder={
            previewSources
              ? "联调副本不接收凭据"
              : configured
                ? "留空保留已有 Key"
                : "输入新 Key"
          }
          onChange={(e) => change(e.target.value)}
        />
        <button
          type="button"
          className="icon"
          disabled={locked || previewSources}
          aria-label={show ? "隐藏密钥" : "显示密钥"}
          onClick={() => toggle(!show)}
        >
          {show ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      <small>仅显示本次输入。保存后由本机后端加密保管。</small>
    </div>
  );
}

export function DeskSourceForm({
  model: m,
  onGrid,
}: {
  model: SourceForm;
  onGrid?: () => void;
}) {
  const s = m.source,
    locked = !!m.blockedReason || m.busy;
  return (
    <Drawer
      title={sourceTitle(s) + " · 配置"}
      close={m.close}
      busy={m.busy}
      classes="ui-sources"
      actions={
        <>
          <button
            type="button"
            className="btn"
            disabled={m.busy}
            onClick={m.close}
          >
            取消
          </button>
          <button
            type="button"
            className="btn gold"
            disabled={locked || previewSources}
            onClick={m.save}
          >
            {m.busy ? "保存中" : "保存配置"}
          </button>
        </>
      }
    >
      <h3>{sourceRole(s)}</h3>
      <Note>
        {m.setup.note}
        {s.sync_supported === false ? " 全市场盘后同步使用扶摇。" : ""}
      </Note>
      {m.setup.requiresKey && (
        <Credential
          id={m.keyId}
          value={m.key}
          change={m.setKey}
          configured={s.configured}
          locked={locked}
        />
      )}
      <label className="ui-check">
        <input
          type="checkbox"
          disabled={locked}
          checked={m.enabled}
          onChange={(e) => {
            m.setEnabled(e.target.checked);
            if (!e.target.checked && !s.active) m.setActive(false);
          }}
        />
        启用来源
      </label>
      {sourceId(s) !== "tickflow-public" && (
        <label className="ui-check">
          <input
            type="checkbox"
            disabled={!m.enabled || locked || !!s.active}
            checked={m.active}
            onChange={(e) => m.setActive(e.target.checked)}
          />
          设为当前来源
        </label>
      )}
      {s.active && (
        <p className="sub">
          当前已选择此来源。如需切换，请在另一个来源中设为当前。停用时不会自行切换。
        </p>
      )}
      <p className="sub">
        配置保存与能力验证分开。保存后可手动验证，打开页面不联网。
      </p>
      {onGrid && (
        <button
          type="button"
          disabled={m.busy || !!m.key}
          className="btn"
          onClick={() => {
            m.close();
            onGrid();
          }}
        >
          查看能力矩阵
        </button>
      )}
      {previewSources && (
        <Note>本机副本只能预览配置和已有回执，未接入凭据或外部验证。</Note>
      )}
      {(m.error || m.blockedReason) && (
        <ErrorBox message={m.error || m.blockedReason} />
      )}
    </Drawer>
  );
}

function Result({
  value: v,
  label,
  selected,
}: {
  value: Row;
  label?: string;
  selected?: boolean;
}) {
  const status = capabilityState(v);
  return (
    <span
      title={[v.name, v.reason, v.checked_at && dateTime(v.checked_at)]
        .filter(Boolean)
        .join(" · ")}
      className={"tag ui-cap " + status + (selected ? " highlighted" : "")}
    >
      {label || capabilityStateLabels[status]}
    </span>
  );
}
function Grid({ model: m, subject: s }: { model: SourceModel; subject: Row }) {
  const [status, filter] = useState("");
  const fields = matchedFeeds(s, status);
  const close = () => m.viewMatrix("");
  return (
    <Sheet
      title="行情来源 · 九项能力"
      close={close}
      back="关闭"
      classes="ui-sources"
      actions={
        <>
          <a className="btn" href="#data" onClick={close}>
            公开补充与缺口
          </a>
          <button
            className="btn gold"
            type="button"
            disabled={!!m.busy || !!m.refreshReason}
            onClick={() => {
              close();
              m.setEditing(s);
            }}
          >
            配置 {sourceTitle(s)}
          </button>
        </>
      }
    >
      <Note>
        按高亮来源的验证结果筛选。通过仅代表上次小样请求成功。拒绝访问与项目未接入分别列出，超时保留待核验。
      </Note>
      <div className="two">
        <Field
          label="高亮来源"
          items={m.sources.map((x) => [sourceId(x), sourceTitle(x)] as const)}
          value={sourceId(s)}
          change={m.viewMatrix}
        />
        <Field
          label="能力状态"
          items={sourceStates}
          value={status}
          change={filter}
        />
      </div>
      <DataRows
        caption="来源能力对照"
        heads={["能力", ...m.sources.map(sourceTitle)]}
        align={Object.fromEntries(
          m.sources.map((_, i) => [i + 1, "center" as const]),
        )}
        sortBy={[
          (r) => r[1],
          ...m.sources.map(
            (x) =>
              ([key]: (typeof feedLabels)[number]) =>
                capabilityStateLabels[capabilityState(capabilityFor(x, key))],
          ),
        ]}
        rows={fields}
        rowKey={(r) => r[0]}
        cells={([key, label]) => [
          label,
          ...m.sources.map((x) => (
            <Result value={capabilityFor(x, key)} selected={x === s} />
          )),
        ]}
        reset={() => filter("")}
      />
      <Fold
        title={sourceTitle(s) + " · 能力详情与来源说明"}
        meta={fields.length + " 项"}
        expanded
      >
        <p className="sub">
          {s.description || s.configuration_note || sourceSetup(s).note}
        </p>
        {fields.map(([key, label]) => {
          const v = capabilityFor(s, key);
          return (
            <div className="ui-source-fact" key={key}>
              <div className="spread">
                <b>{label}</b>
                <Result value={v} />
              </div>
              <p>{v.reason || "尚无可核验的结果。"}</p>
              <small>
                {v.checked_at ? dateTime(v.checked_at) : "尚未验证"}
                {v.sample ? " · " + v.sample : ""}
              </small>
            </div>
          );
        })}
        <Warnings items={s.warnings} />
      </Fold>
    </Sheet>
  );
}

export function SupplementDetails({ data: d }: { data?: Row }) {
  const c = supplementCoverageView(d);
  if (!d || !c.date) return <Note>暂无已核验的公开补充档案。</Note>;
  const range = (v: typeof c.up) =>
    [
      v.label,
      v.covered != null && v.total != null ? v.covered + " / " + v.total : "—",
      v.gapLabel,
    ] as [string, string, string];
  return (
    <div className="stack">
      <h3>
        {c.date} · {d.name || "公开接口与历史池"}
      </h3>
      <Metrics
        rows={[
          [
            "封板明细",
            Number.isInteger(d.seal_rows) ? d.seal_rows + " 条" : "—",
            d.seal_complete ? "已验收" : "待核验",
          ],
          range(c.sector),
          [
            "板块资金",
            c.fundLabel,
            d.fund_flow_complete && Number.isInteger(d.fund_flow_rows)
              ? d.fund_flow_rows + " 条"
              : "无净流入读数",
          ],
        ]}
      />
      <Metrics rows={[range(c.up), range(c.down)]} />
      {c.rolling ? (
        <>
          <h3>
            近一年 · {c.rolling.start} 至 {c.rolling.end}
          </h3>
          <Metrics rows={c.rolling.pools.map(range)} />
        </>
      ) : (
        <Note>近一年覆盖未核验，不能借用年内统计。</Note>
      )}
      <p>
        {d.seal_sequence_available
          ? "存在封单时序资料，需分别核对时间和范围。"
          : "封单快照无法说明盘中稳定性。"}
        指数成交额与净流入分别统计，日行情和历史成员分开核验。
      </p>
      {c.missing && <Note warm>{c.missing}</Note>}
      {d.description && <p className="sub">{d.description}</p>}
      {d.failure_reason && <Note warm>{d.failure_reason}</Note>}
    </div>
  );
}

export function DeskMarketSources({ model: m }: { model: SourceModel }) {
  const [extra, show] = useState(false);
  const result = m.result,
    sources = m.sources,
    s = sources.find((r) => sourceId(r) === m.matrix);
  const d = m.supplement,
    c = m.coverage;
  const blocked = !!m.refreshReason || !!m.busy;
  return (
    <>
      <div className="elastic ui-source-tools">
        <button
          type="button"
          className="icon"
          disabled={m.result.loading || !!m.busy}
          aria-label="刷新来源"
          onClick={m.reload}
        >
          <RefreshCw size={15} />
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={!sources.length}
          onClick={() => m.viewMatrix(sourceId(sources[0]))}
        >
          九项能力对照
          <ArrowRight size={15} />
        </button>
      </div>
      <div className="stack ui-source-content">
        {(result.error || m.error) && (
          <ErrorBox message={result.error || m.error} retry={m.reload} />
        )}
        {!!sources.length && m.refreshReason && <Note>{m.refreshReason}</Note>}
        {result.loading && !result.data ? (
          <Loading />
        ) : sources.length ? (
          <div className="three">
            {sources.map((r) => {
              const id = sourceId(r),
                setup = sourceSetup(r),
                verified = matchedFeeds(r, "verified").length;
              return (
                <section
                  className="card pad stack ui-feed"
                  key={id}
                  aria-label={sourceTitle(r)}
                >
                  <div className="spread">
                    <span className="symbol">
                      <Database size={19} />
                    </span>
                    <div className="elastic">
                      {r.active && <span className="tag amber">当前</span>}
                      <span className="tag">
                        {setup.requiresKey ? "需要 Key" : "无需 Key"}
                      </span>
                    </div>
                  </div>
                  <div>
                    <h2>{sourceTitle(r)}</h2>
                    <p className="sub mt8">{sourceRole(r)}</p>
                  </div>
                  <div
                    className="elastic"
                    aria-label={sourceTitle(r) + "能力状态"}
                  >
                    {feedLabels.map(([key, name]) => {
                      const cap = capabilityFor(r, key);
                      return capabilityState(cap) === "unsupported" ? null : (
                        <Result key={key} label={name} value={cap} />
                      );
                    })}
                  </div>
                  <p className="sub">{setup.note}</p>
                  <div className="ui-source-meta">
                    <div>
                      {r.enabled ? "已启用" : "已停用"} ·{" "}
                      {!setup.requiresKey
                        ? "免 Key"
                        : r.configured
                          ? "凭据已配置"
                          : "待配置凭据"}
                    </div>
                    <div>
                      最近验证{" "}
                      {r.last_verified_at || r.verified_at
                        ? dateTime(r.last_verified_at || r.verified_at)
                        : "尚未验证"}
                      {verified ? " · " + verified + " 项通过" : ""}
                    </div>
                  </div>
                  <div className="elastic">
                    <button
                      type="button"
                      className="btn small"
                      disabled={blocked}
                      onClick={() => m.setEditing(r)}
                    >
                      配置
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => m.viewMatrix(id)}
                    >
                      查看能力
                    </button>
                    <button
                      type="button"
                      className="link"
                      disabled={
                        previewSources ||
                        blocked ||
                        !r.enabled ||
                        (setup.requiresKey && !r.configured)
                      }
                      onClick={() => m.verify(r)}
                    >
                      <ShieldCheck size={14} />
                      {m.busy === id ? "验证中" : "验证能力"}
                    </button>
                  </div>
                </section>
              );
            })}
          </div>
        ) : !result.error ? (
          <Note>暂无可读取的来源配置。</Note>
        ) : null}
        <section className="card pad stack">
          <div className="spread">
            <h2>公开数据补充</h2>
            <span className="tag">{c.date || "范围说明"}</span>
          </div>
          <div className="ui-feed-item">
            <span className="symbol">
              <ListOrdered size={18} />
            </span>
            <div>
              <b>封板、涨跌停池</b>
              <p className="sub">
                {c.date && Number.isInteger(d?.seal_rows)
                  ? "封板明细 " +
                    d.seal_rows +
                    " 条，" +
                    (d.seal_complete ? "已验收。" : "待核验。")
                  : "尚无已核验的封板明细。"}
                按交易日核对实际覆盖，已取得但未验完整的资料单独列出。
              </p>
            </div>
          </div>
          <div className="ui-feed-item">
            <span className="symbol">
              <Layers3 size={18} />
            </span>
            <div>
              <b>板块日行情与资金</b>
              <p className="sub">
                日行情{" "}
                {c.sector.covered == null
                  ? "待核验"
                  : c.sector.covered + " / " + c.sector.total + " 组"}{" "}
                · 板块资金{c.fundLabel}
                。指数行情和历史成员分别核验，成交额不作为资金净流入。
              </p>
            </div>
          </div>
          <div className="elastic">
            <button
              className="btn small"
              type="button"
              onClick={() => show(true)}
            >
              补充范围与限制
            </button>
            <a className="link" href="#data">
              到数据中心核对
            </a>
          </div>
        </section>
        <p className="sub">
          能力标签代表已接入项目，绿色为上次小样验证可用。完整状态与逐项说明见九项能力对照。
          {previewSources && "本机联调未接入真实凭据，关闭保存和联网验证。"}
        </p>
      </div>
      {s && <Grid model={m} subject={s} />}
      {extra && (
        <Sheet
          title="公开补充 · 范围与限制"
          close={() => show(false)}
          actions={
            <a className="btn" href="#data" onClick={() => show(false)}>
              到数据中心核对
            </a>
          }
        >
          <SupplementDetails data={d} />
        </Sheet>
      )}
      {m.probe && (
        <Sheet
          title={m.probe.source_name + " · 本次验证结果"}
          close={() => m.setProbe(null)}
        >
          <DataRows
            caption="本次验证能力"
            sortBy={[
              (r) => r.name || r.key,
              (r) => capabilityStateLabels[capabilityState(r)],
              (r) => r.reason,
              (r) => r.checked_at,
            ]}
            align={{ 1: "center", 2: "left" }}
            heads={["能力", "状态", "检查说明", "检查时间"]}
            rows={(m.probe.capabilities || m.probe.items || []) as Row[]}
            rowKey={(v) => v.key || v.name}
            cells={(v) => [
              v.name || v.key,
              <Result value={v} />,
              <div className="ui-wrap">{v.reason}</div>,
              dateTime(v.checked_at),
            ]}
            empty={
              <Note>
                {m.probe.message ||
                  m.probe.reason ||
                  "验证已完成，请核对逐项记录。"}
              </Note>
            }
          />
          <Warnings items={m.probe.warnings} />
        </Sheet>
      )}
    </>
  );
}
