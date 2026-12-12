import { useEffect, useRef, useState } from "react";
import { Crosshair, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import type {
  AnnotationPanelProps,
  AnnotationController,
} from "../../components/ChartDrawingTools";
import {
  annotationColors,
  defaultLineColor,
  levelOriginLabel,
  lineAlertRules,
  lineMatchesScope,
  lineTypeLabels,
  lineTypeModes,
  savedLineSettings,
  type ChartLine,
  type ChartLineType,
} from "../../components/chartAnnotations";
import { api, type Row } from "../../lib/api";
import { num, percent } from "../../lib/format";
import { canWatch, setRule, validLineInput } from "./drawingSettings";
import { finite } from "./deskData";

type Tab = "manual" | "auto" | "saved";
type Props = AnnotationPanelProps & { last?: Row; period: string };
const lineColors = {
  blue: "蓝",
  amber: "金",
  red: "红",
  green: "绿",
  violet: "紫",
};
const rules = {
  support_reclaim: ["支撑回踩收回", "回踩后收盘不低于支撑"],
  support_breakdown: ["支撑失守", "风险提示，不自动加入自选"],
  pressure_close_breakout: ["收盘突破", "从未站上到收盘严格站上"],
  pressure_touch: ["日内触及", "日内最低至最高价包含线价"],
};
function resetForm(s: AnnotationController, line?: ChartLine) {
  s.setDrawing(false);
  s.setEditing(line || null);
  s.setLabel(line?.label || "");
  s.setPrice(line ? String(line.price) : "");
  s.setColor(line?.color || defaultLineColor("support"));
  s.setSettings(line ? savedLineSettings(line) : s.defaults());
  s.setError("");
}

function Manual({
  state: s,
  last,
  done,
  showLine,
}: {
  state: AnnotationController;
  last?: Row;
  done: () => void;
  showLine?: (id: string, visible: boolean) => void;
}) {
  const { line_type, alert_modes, auto_watchlist } = s.settings;
  const scope = s.editing || s.scope;
  const same = !s.editing || lineMatchesScope(s.editing, s.scope);
  const automatic = canWatch(alert_modes);
  const usePrice =
    finite(last?.close) && last.close > 0 && !last.noon_provisional;
  return (
    <form
      className="desk-tool-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        if (s.busy || !s.scope || s.result.loading || s.drawing) return;
        if (
          !validLineInput(s.price) &&
          !(s.editing && String(s.editing.price) === s.price)
        ) {
          s.setError("请填写大于零且不超过一亿的有效价位，最多四位小数。");
          return;
        }
        if (await s.save()) {
          if (s.editing) showLine?.(s.editing.annotation_id, true);
          s.setShow(true);
          done();
        }
      }}
    >
      <div className="desk-tool-row">
        <strong>{s.editing ? "编辑" : "新增"}水平线</strong>
        <small>
          {!scope
            ? "口径待核"
            : scope.price_basis === "none"
              ? s.isIndex
                ? "原始点位"
                : "未复权原价"
              : "本地前复权 · " + scope.anchor_date}
        </small>
      </div>
      {!same && (
        <p role="status">
          修改原保存价格和原锚。图上换算价只用于显示，不能用当前图取价覆盖。
        </p>
      )}
      <div className="desk-tool-tabs" role="group" aria-label="线型">
        {(["support", "resistance", "reference"] as ChartLineType[]).map(
          (kind) => (
            <button
              type="button"
              key={kind}
              aria-pressed={line_type === kind}
              disabled={s.busy}
              onClick={() => {
                if (kind === line_type) return;
                s.setSettings(s.defaults(kind));
                s.setColor(defaultLineColor(kind));
                s.setError("");
              }}
            >
              {lineTypeLabels[kind].slice(0, -1)}
            </button>
          ),
        )}
      </div>
      <label className="desk-tool-field">
        {s.isIndex ? "水平线点位" : "水平线价格"}
        <input
          type="number"
          inputMode="decimal"
          step="any"
          min="0.0001"
          max="100000000"
          value={s.price}
          disabled={s.busy}
          onChange={(event) => {
            s.setPrice(event.target.value);
            s.setError("");
          }}
          placeholder="输入或在图上选择"
        />
      </label>
      <div className="desk-tool-row">
        <button
          className="btn small"
          type="button"
          aria-pressed={s.drawing}
          disabled={s.busy || !s.scope || !same}
          onClick={() => {
            s.setDrawing(!s.drawing);
            s.setError("");
          }}
        >
          <Crosshair size={15} />
          {s.drawing ? "取消取价" : "主图取价"}
        </button>
        <button
          className="link"
          type="button"
          disabled={s.busy || !same || !usePrice}
          title={
            usePrice
              ? last?.date + " · " + num(last?.close, 4)
              : "该档无可使用的收盘价"
          }
          onClick={() => {
            s.setPrice(String(Number(last?.close.toFixed(4))));
            s.setDrawing(false);
            s.setError("");
          }}
        >
          {last?.complete === false ? "使用形成中末价" : "使用当前收盘"}
        </button>
      </div>
      {s.drawing && (
        <p className="desk-tool-hint" role="status">
          在价格主图上点击取价，按 Esc 取消。
        </p>
      )}
      <label className="desk-tool-field">
        名称
        <input
          aria-label="水平线名称"
          maxLength={40}
          placeholder="选填，最多 40 字"
          value={s.label}
          onChange={(event) => s.setLabel(event.target.value)}
          disabled={s.busy}
        />
      </label>
      <div className="desk-tool-ink" role="group" aria-label="水平线颜色">
        {Object.entries(lineColors).map(([color, name]) => (
          <button
            type="button"
            key={color}
            aria-label={"选择" + name + "色线"}
            aria-pressed={s.color === color}
            disabled={s.busy}
            onClick={() => s.setColor(color)}
          >
            <i style={{ backgroundColor: annotationColors[color] }} />
          </button>
        ))}
      </div>
      {!s.isIndex && line_type !== "reference" ? (
        <>
          <strong>盘后提醒</strong>
          {lineTypeModes[line_type].map((mode) => {
            const key = mode as keyof typeof rules;
            return (
              <label
                className="desk-tool-switch"
                key={key}
                title={lineAlertRules[key].hint}
              >
                <span>
                  {rules[key][0]}
                  <small>{rules[key][1]}</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  disabled={s.busy}
                  checked={alert_modes.includes(key)}
                  onChange={(event) =>
                    s.setSettings(
                      setRule(s.settings, key, event.target.checked),
                    )
                  }
                />
              </label>
            );
          })}
          <label className="desk-tool-switch">
            <span>
              触发后自动加入自选
              <small>
                {!automatic
                  ? "需要先选择非风险提醒"
                  : s.isWatchlisted
                    ? "已有自选保留原加入日和基准"
                    : "仅当非风险提醒命中时加入"}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              disabled={s.busy || !automatic}
              checked={automatic && auto_watchlist}
              onChange={(event) =>
                s.setSettings({
                  ...s.settings,
                  auto_watchlist: event.target.checked,
                })
              }
            />
          </label>
        </>
      ) : (
        <p>
          {s.isIndex ? "指数只保存原始点位" : "参考线只显示在图上"}
          ，不设置个股提醒或自动自选。
        </p>
      )}
      <button
        type="submit"
        className="desk-tool-save"
        disabled={s.busy || !s.scope || s.result.loading || s.drawing}
      >
        {s.busy
          ? "保存中…"
          : s.editing
            ? "保存修改"
            : import.meta.env.VITE_DESK_PREVIEW === "1"
              ? "保存到联调副本"
              : "保存水平线"}
      </button>
      {s.editing && (
        <button
          type="button"
          className="link"
          disabled={s.busy}
          onClick={() => {
            resetForm(s);
            done();
          }}
        >
          取消编辑
        </button>
      )}
      <p>
        {import.meta.env.VITE_DESK_PREVIEW === "1"
          ? "只在本机副本保存，核验任务不运行，不会改动现用自选。"
          : alert_modes.length
            ? "保存后按已发布日线核验。首次触发后继续 60 个交易日，后续提醒不延长。"
            : "不启用提醒，日、周、月 K 共用原保存价格和口径。"}
      </p>
    </form>
  );
}

function Candidates({
  state: s,
  period,
  done,
}: {
  state: AnnotationController;
  period: string;
  done: () => void;
}) {
  const preview = s.preview;
  const clear = () => {
    s.setPreview(null);
    s.setSelectedCandidates([]);
    s.setError("");
  };
  return (
    <div className="desk-tool-stack">
      <p>
        按已发布报价离线计算。只使用本周期完整报价，保存候选不启用提醒或自动自选。
      </p>
      <label className="desk-tool-row">
        回看范围
        <select
          aria-label="支撑压力回看范围"
          value={s.lookback}
          disabled={s.busy}
          onChange={(event) => {
            s.setLookback(Number(event.target.value));
            clear();
          }}
        >
          {[60, 120, 240].map((n) => (
            <option key={n} value={n}>
              {n} 根{period} K
            </option>
          ))}
        </select>
      </label>
      <button
        className="btn"
        type="button"
        disabled={s.busy || !s.scope || s.result.loading}
        onClick={() => void s.calculateLevels()}
      >
        {s.busy ? "处理中…" : preview ? "重新计算候选" : "预览支撑压力候选"}
      </button>
      {preview && (
        <>
          <div className="desk-tool-source">
            <strong>参考收盘　{num(preview.reference_price, 4)}</strong>
            <small>
              {preview.reference_date || "参考日待核"} · 完整报价{" "}
              {preview.complete_bars} 根 ·{" "}
              {preview.parameters.price_basis === "none"
                ? "未复权"
                : "本地前复权"}
            </small>
          </div>
          {preview.reason && <p role="status">{preview.reason}</p>}
          {!preview.reason && !preview.items?.length && (
            <p role="status">这个窗口没有可核验的候选水平线。</p>
          )}
          {(preview.items || []).map((item: Row) => (
            <label key={item.candidate_id} className="desk-tool-check">
              <input
                type="checkbox"
                disabled={s.busy || item.saved}
                checked={
                  !!item.saved ||
                  s.selectedCandidates.includes(item.candidate_id)
                }
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  s.setSelectedCandidates((ids) =>
                    checked
                      ? [...ids, item.candidate_id]
                      : ids.filter((id) => id !== item.candidate_id),
                  );
                }}
              />
              <span>
                <b>
                  {item.line_type === "support" ? "支撑" : "压力"}{" "}
                  {num(item.price, 4)}
                </b>{" "}
                {finite(item.distance_pct) && percent(item.distance_pct)}{" "}
                {item.saved ? " · 已保存" : ""}
                <small>
                  {item.touches} 处分型 · 最近 {item.last_pivot_date} ·{" "}
                  {item.confirmed_on} 确认
                </small>
              </span>
            </label>
          ))}
          {!!preview.items?.length && (
            <button
              type="button"
              className="desk-tool-save"
              disabled={s.busy || !s.selectedCandidates.length}
              onClick={async () => {
                if (await s.saveLevels()) {
                  s.setShow(true);
                  done();
                }
              }}
            >
              保存所选水平线 · {s.selectedCandidates.length}
            </button>
          )}
          <button
            type="button"
            className="link"
            disabled={s.busy}
            onClick={clear}
          >
            收起候选
          </button>
          {preview.notice && <p>{preview.notice}</p>}
        </>
      )}
      <details className="compact-details">
        <summary>如何确认</summary>
        <p>
          用转折两侧各两根完整可比报价确认，缺口会切断候选窗口。相近价位合并为一档，支撑和压力各最多三档。图上可见范围和候选回看范围可分别调整。
        </p>
      </details>
    </div>
  );
}

function Saved({
  state: s,
  displayedIds,
  onDisplayChange,
  onDisplayAllChange,
  edit,
}: AnnotationPanelProps & { edit: (line?: ChartLine) => void }) {
  const [remove, setRemove] = useState<string | null>(null);
  const ready = s.views.filter((v) => v.price != null);
  const visible = ready.filter(
    (v) => displayedIds?.has(v.line.annotation_id) ?? s.show,
  );
  const all = ready.length ? visible.length === ready.length : s.show;
  return (
    <div className="desk-tool-stack">
      <label className="desk-tool-switch">
        <span>
          显示划线
          <small>
            显示与提醒独立 · 本图 {visible.length} / {ready.length}
          </small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={all}
          onChange={(event) =>
            (onDisplayAllChange || s.setShow)(event.target.checked)
          }
        />
      </label>
      {s.result.loading && !s.lines.length ? (
        <p>正在读取水平线…</p>
      ) : (
        !s.lines.length &&
        !s.result.error && (
          <>
            <p>
              还没有保存水平线。可以手动输入、在价格主图上取价或预览自动支撑压力。
            </p>
            <button type="button" className="btn" onClick={() => edit()}>
              开始划线
            </button>
          </>
        )
      )}
      {s.views.map((view) => {
        const { line } = view;
        const id = line.annotation_id;
        const label =
          line.label || lineTypeLabels[savedLineSettings(line).line_type];
        const shown = displayedIds?.has(id) ?? s.show;
        const { alert_modes, auto_watchlist } = savedLineSettings(line);
        return (
          <article className="desk-saved-line" key={id}>
            <div className="desk-tool-row">
              <strong>
                <i style={{ backgroundColor: annotationColors[line.color] }} />
                {label} · {num(line.price, 4)}
              </strong>
              {view.price != null && onDisplayChange && (
                <button
                  className="icon-btn"
                  type="button"
                  aria-pressed={shown}
                  onClick={() => onDisplayChange(id, !shown)}
                  aria-label={(shown ? "隐藏" : "显示") + "水平线 " + label}
                >
                  {shown ? <Eye size={16} /> : <EyeOff size={16} />}
                </button>
              )}
            </div>
            <small>
              {line.price_basis === "none"
                ? "未复权"
                : "前复权锚 " + line.anchor_date}{" "}
              · {levelOriginLabel(line)}
            </small>
            {view.price == null ? (
              <p>{view.reason}</p>
            ) : (
              view.converted && (
                <p>本图 {num(view.price, 4)} · 已按当前锚换算</p>
              )
            )}
            <p>
              {alert_modes
                .map(
                  (k) => lineAlertRules[k as keyof typeof lineAlertRules].title,
                )
                .join(" / ") || "不提醒"}
              {auto_watchlist && canWatch(alert_modes) ? " · 触发入自选" : ""}
              {line.first_alert_date &&
                " · 首次提醒 " +
                  line.first_alert_date +
                  "，此后继续 60 个交易日"}
            </p>
            {remove === id ? (
              <div className="desk-remove-line">
                <p>确认删除这条水平线和关联提醒记录？</p>
                <button
                  className="btn small"
                  type="button"
                  onClick={() => setRemove(null)}
                  disabled={s.busy}
                >
                  取消
                </button>
                <button
                  className="btn small danger"
                  type="button"
                  disabled={s.busy}
                  onClick={async () => {
                    if (
                      await s.mutate(
                        () =>
                          api(
                            "/instruments/" +
                              encodeURIComponent(line.instrument_id) +
                              "/annotations/" +
                              encodeURIComponent(id),
                            { method: "DELETE" },
                          ),
                        "水平线已移除",
                      )
                    )
                      setRemove(null);
                  }}
                >
                  确认删除
                </button>
              </div>
            ) : (
              <div className="desk-tool-row">
                <button
                  className="btn small"
                  type="button"
                  onClick={() => edit(line)}
                  disabled={s.busy}
                >
                  <Pencil size={14} />
                  编辑
                </button>
                <button
                  className="link danger-text"
                  type="button"
                  disabled={s.busy}
                  onClick={() => setRemove(id)}
                >
                  <Trash2 size={14} />
                  删除
                </button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export default function DeskDrawing(props: Props) {
  const { state: s, period, last } = props;
  const [tab, setTab] = useState<Tab>("manual");
  const node = useRef<HTMLDivElement>(null);
  function change(to: Tab) {
    if (s.busy) return;
    s.setDrawing(false);
    if (tab === "auto" && to !== "auto") {
      s.setPreview(null);
      s.setSelectedCandidates([]);
    }
    s.setError("");
    setTab(to);
  }
  useEffect(() => {
    const view = node.current?.closest(".entry-chart-controls");
    if (view) view.scrollTop = 0;
  }, [tab, s.error]);
  const done = () => setTab("saved");
  return (
    <div className="desk-tool-stack" ref={node}>
      <div role="group" aria-label="水平线工具" className="desk-tool-tabs">
        {(["manual", "auto", "saved"] as const).map((k) => (
          <button
            type="button"
            key={k}
            disabled={s.busy}
            aria-pressed={tab === k}
            onClick={() => change(k)}
          >
            {k === "manual"
              ? s.editing
                ? "编辑"
                : "手动"
              : k === "auto"
                ? "自动候选"
                : "已存 " + s.lines.length}
          </button>
        ))}
      </div>
      {(s.error || s.result.error) && (
        <p className="error-text" role="alert">
          {s.error || s.result.error}
          {s.result.error && (
            <button className="link" onClick={s.result.reload}>
              重试
            </button>
          )}
        </p>
      )}
      {tab === "manual" ? (
        <Manual
          state={s}
          last={last}
          done={done}
          showLine={props.onDisplayChange}
        />
      ) : tab === "auto" ? (
        <Candidates state={s} period={period} done={done} />
      ) : (
        <Saved
          {...props}
          edit={(line) => {
            resetForm(s, line);
            change("manual");
          }}
        />
      )}
    </div>
  );
}
