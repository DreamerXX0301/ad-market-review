import ChartAction from "./ChartAction";
import type { ReactNode } from "react";
import {
  Activity,
  Bell,
  BookOpen,
  ChartBar,
  CircleAlert,
  Crosshair,
  Eye,
  EyeOff,
  Focus,
  History,
  List,
  Maximize2,
  Minimize2,
  Minus,
  MoveHorizontal,
  Plus,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import type { ToolView } from "./DeskChartBar";
import type { DeskChartLayer } from "./DeskChartLayers";
import type {
  PriceVolumeProfile,
  PriceVolumeView,
} from "../../components/chartPriceVolumePresentation";
import { num, percent } from "../../lib/format";
import {
  colors,
  finite,
  periodName,
  type Scene,
  type Zoom,
} from "./studioGeometry";

export function StudioLabelMode({
  clean,
  detailed,
  setDetailed,
}: {
  clean?: boolean;
  detailed: boolean;
  setDetailed: (on: boolean) => void;
}) {
  return (
    <div className="studio-label-mode" role="group" aria-label="主图标注">
      <span>{clean ? "净图中" : "标注"}</span>
      <div className="studio-seg">
        <ChartAction
          type="button"
          aria-label="自动标注"
          aria-pressed={!detailed}
          hint="用短名标明涨停、跌停、回封、炸板。标注密集时优先保留这些事件。按 L 切换"
          onClick={() => setDetailed(false)}
        >
          自动
        </ChartAction>
        <ChartAction
          type="button"
          aria-label="详细标注"
          aria-pressed={detailed}
          hint="空间允许时显示事件全名和更多转折价格，事件数量不变。按 I 查看本根行情"
          onClick={() => setDetailed(true)}
        >
          详细
        </ChartAction>
      </div>
    </div>
  );
}

export function StudioSwitch({
  label,
  note,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  note?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="studio-switch"
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>
        <strong>{label}</strong>
        {note && <small>{note}</small>}
      </span>
      <i aria-hidden="true" />
    </button>
  );
}

export function Destination({
  title,
  note,
  icon: Icon,
  action,
  disabled,
}: {
  title: string;
  note?: string;
  icon: LucideIcon;
  action: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="desk-chart-layer"
      type="button"
      disabled={disabled}
      onClick={action}
    >
      <Icon size={17} />
      <span>
        <strong>{title}</strong>
        {note && <small>{note}</small>}
      </span>
    </button>
  );
}
export function StudioZoom({
  zoom,
  fit,
  setFit,
  disabled,
  more = false,
}: {
  zoom: (kind: Zoom) => void;
  fit: boolean;
  setFit: (n: boolean) => void;
  disabled: boolean;
  more?: boolean;
}) {
  const controls = {
    out: [Minus, "缩小", "显示更多 K 线，查看更长的走势。"],
    in: [Plus, "放大", "拉宽每根 K 线，查看价格细节。"],
    recent: [Focus, "聚焦近期", "回到最新一段 K 线并放大。"],
    default: [RotateCcw, "恢复默认", "恢复默认显示范围，保留图表偏好。"],
    all: [MoveHorizontal, "显示全部", "显示当前已加载的全部 K 线。"],
    fit: [
      fit ? Maximize2 : Minimize2,
      fit ? "恢复大图" : "适配一屏",
      fit
        ? "恢复图表高度，可上下滚动看副图。"
        : "在一屏内看主图和已开启的副图。",
    ],
  } as const;
  const keys = more
    ? (["recent", "all", "default", "in", "out", "fit"] as const)
    : (["out", "in", "recent", "default", "all", "fit"] as const);
  return (
    <div
      className={more ? "desk-layer-actions" : "studio-zoom"}
      role="group"
      aria-label="查看范围"
    >
      {keys.map((key) => {
        const [Icon, title, hint] = controls[key];
        return (
          <ChartAction
            key={key}
            type="button"
            className={more ? "btn small" : "icon-btn"}
            hint={hint}
            aria-label={title}
            disabled={disabled}
            onClick={() => (key === "fit" ? setFit(!fit) : zoom(key))}
          >
            {more ? title : <Icon size={16} />}
          </ChartAction>
        );
      })}
    </div>
  );
}
export type StudioGroup = {
  title: string;
  items: { id: string; name: string }[];
  select: (id: string) => void;
};
export type StockActions = {
  profile?: () => void;
  closeForSettings?: () => void;
  alerts?: () => void;
  research?: () => void;
};
export function StudioMore({
  zoom,
  open,
  example,
  group,
  stock,
  sector,
  actions,
  hasBars,
  replay,
}: {
  zoom: ReactNode;
  open: (v: ToolView) => void;
  example: () => void;
  group?: StudioGroup;
  stock: boolean;
  sector?: boolean;
  actions?: StockActions;
  hasBars: boolean;
  replay: boolean;
}) {
  return (
    <div className="desk-tool-stack">
      <strong>查看范围</strong>
      {zoom}
      {sector && (
        <p>
          「恢复大图」展开各副图高度，短屏可在图内上下滚动。窗口全屏在标题栏切换。
        </p>
      )}
      <Destination
        icon={Crosshair}
        title="滑动读数示例"
        note="用本图最后几根报价演示逐根读数"
        action={example}
        disabled={!hasBars}
      />
      {(!sector || group) && (
        <Destination
          icon={List}
          title="同组标的"
          note={group ? "切换有图的标的" : "本次从单一标的打开"}
          action={() => open("list")}
        />
      )}
      <Destination
        icon={Crosshair}
        title="本根行情"
        note="查看报价、交易日距离与至今涨幅"
        action={() => open("quote")}
        disabled={!hasBars}
      />
      {!sector && (
        <Destination
          icon={History}
          title="事件与标记"
          note={stock ? "涨跌停、板型、策略与自选基准" : "本图历史事件与标记"}
          action={() => open("event")}
        />
      )}
      <Destination
        icon={Activity}
        title="指标与背离"
        note="指标定义、量能及信号"
        action={() => open("signals")}
      />
      <Destination
        icon={CircleAlert}
        title="数据缺口"
        note={
          sector
            ? "核对日行情窗口、缺报价日期和指标断层"
            : "查看预热断层、缺口和锚点"
        }
        action={() => open("gaps")}
      />
      {stock && !replay && (
        <>
          <Destination
            icon={ChartBar}
            title="筹码分布"
            note="本地 CSV · 授权价档"
            action={() => open("chip")}
          />
          {actions?.alerts && (
            <Destination
              icon={Bell}
              title="行情提醒记录"
              note="手动画线与自动量价"
              action={actions.alerts}
            />
          )}
          {actions?.profile && (
            <Destination
              icon={BookOpen}
              title="资料与自选"
              note="查看个股详情、行业题材与观察记录"
              action={actions.profile}
            />
          )}
          {actions?.research && (
            <Destination
              icon={BookOpen}
              title="转到个股研究"
              note="带入所选标的与日期"
              action={actions.research}
            />
          )}
        </>
      )}
      <p>
        悬停看读数，点击固定，再点解除。触屏长按后滑动读数，直接横滑平移。拖动底部选框平移，拉动两端缩放。方向键逐根查看，Home
        和 End 跳到窗口两端，I 查看本根行情，C 切换净图，L 切换自动或详细标注。
      </p>
    </div>
  );
}
export function StudioList({
  group,
  id,
  name,
}: {
  group?: StudioGroup;
  id: string;
  name: string;
}) {
  const items = group?.items || [{ id, name }];
  return (
    <div className="desk-tool-stack">
      <div className="desk-tool-row">
        <strong>{group?.title || "当前标的"}</strong>
        <small>{items.length} 只</small>
      </div>
      <p>
        {group
          ? "按打开时的顺序切换。"
          : "本次查看单一标的，返回列表可查看其他标的。"}
      </p>
      <div>
        {items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            className="desk-chart-layer"
            aria-current={id === item.id}
            disabled={id === item.id || !group}
            onClick={() => group?.select(item.id)}
          >
            <small>{String(i + 1).padStart(2, "0")}</small>
            <span>
              <strong>{item.name}</strong>
            </span>
            <small>{item.id}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
const trendGroups = {
  main: "主线",
  near: "近端线",
  zones: "水平区",
  events: "穿线记录",
};
type Group = keyof typeof trendGroups;
export function LayerSwatch({ layer }: { layer: DeskChartLayer }) {
  const color = layer.visible ? layer.color : "var(--muted)";
  return layer.shape ? (
    <svg width="26" height="14" aria-hidden="true">
      {layer.shape === "band" ? (
        <rect
          x="1"
          y="2"
          width="24"
          height="10"
          stroke={color}
          fill={color}
          fillOpacity=".18"
        />
      ) : (
        <path
          d="M0 7H26"
          stroke={color}
          strokeWidth="2"
          strokeDasharray={layer.dash}
        />
      )}
    </svg>
  ) : (
    <i aria-hidden="true" style={{ background: color }} />
  );
}

function EyeItem({ layer }: { layer: DeskChartLayer }) {
  return (
    <button
      type="button"
      className="desk-chart-layer"
      aria-pressed={layer.visible}
      title={layer.note}
      onClick={() => layer.setVisible(!layer.visible)}
    >
      <LayerSwatch layer={layer} />
      <span>
        <strong>{layer.name}</strong>
        <small>{layer.detail}</small>
      </span>
      {layer.visible ? <Eye size={16} /> : <EyeOff size={16} />}
    </button>
  );
}
export function StudioTrend({
  trend,
  locateConfirmation,
  layers,
  visible,
  show,
  groups,
  groupItems,
  setGroup,
  old,
  toggleOld,
  allOld,
  locate,
  selected,
}: {
  trend: Scene["trend"];
  locateConfirmation: (date: string, other?: string) => void;
  layers: DeskChartLayer[];
  visible: boolean;
  show: (on: boolean) => void;
  groups: Record<Group, boolean>;
  groupItems?: Record<Group, string[]>;
  setGroup: (k: Group, on: boolean) => void;
  old: (i: number) => boolean;
  toggleOld: (i: number, on: boolean) => void;
  allOld: (on: boolean) => void;
  locate: (i: number) => void;
  selected: number | null;
}) {
  const list = [...trend.lines, ...trend.zones]
    .map((t) => layers.find((l) => l.id === t.id))
    .filter((l): l is DeskChartLayer => !!l);
  const every = trend.events.every((_, i) => old(i));
  const keys = Object.keys(trendGroups) as Group[];
  const enabled = (key: Group) =>
    trend.available && (!groupItems || groupItems[key].length > 0);
  const pressed = (key: Group) =>
    visible &&
    groups[key] &&
    (!groupItems ||
      groupItems[key].some((id) =>
        layers.some((layer) => layer.id === id && layer.visible),
      ));
  const ref = trend.reference;
  return (
    <div className="desk-tool-stack">
      <StudioSwitch
        label="自动趋势线"
        checked={groupItems ? keys.some(pressed) : visible}
        onChange={show}
        note="主趋势、近期趋势与水平区"
        disabled={!keys.some(enabled)}
      />
      <strong>趋势图层</strong>
      <div className="studio-pills" role="group" aria-label="按组显示趋势图层">
        {keys.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={pressed(key)}
            disabled={!enabled(key)}
            title={
              groupItems && !enabled(key)
                ? "本窗口没有可核验的" + trendGroups[key]
                : undefined
            }
            onClick={() => {
              if (!groupItems || !visible) show(true);
              setGroup(key, !pressed(key));
            }}
          >
            {trendGroups[key]}
          </button>
        ))}
      </div>
      <strong>末根完整K线的参考价位</strong>
      {ref && (
        <div className="studio-record">
          <strong>
            {ref.date} · {periodName(ref.period)}K 收盘 {num(ref.price)}{" "}
            {ref.unit}
          </strong>
          <small>
            {ref.unit === "点"
              ? "原始点位"
              : ref.basis === "none"
                ? "未复权"
                : "本地前复权 · 锚定 " + ref.asOf}
            {ref.windowStart && ref.bars
              ? ` · 自 ${ref.windowStart} 起 ${ref.bars} 根`
              : ""}
          </small>
          {ref.date !== ref.asOf && (
            <small>
              观察日 {ref.asOf}，形成中的{periodName(ref.period)}K
              不用于确认、延长或判定穿线。
            </small>
          )}
        </div>
      )}
      {list.length ? (
        <div>
          {list.map((l) => (
            <EyeItem key={l.id} layer={l} />
          ))}
        </div>
      ) : (
        <p>{trend.reason || "这组行情没有可展示的自动趋势线。"}</p>
      )}
      {groupItems &&
        trend.zones.map((z) => (
          <p key={z.id}>
            {z.label} · {z.touches} 次触及 · {z.startDate} 至 {z.endDate}
          </p>
        ))}
      {list.length > 0 && (
        <details className="studio-trend-proof">
          <summary>核对转折、确认日与失效条件</summary>
          <p>
            转折两侧各需两根完整可比K线。淡色段仅回看锚点，确认后才可用。拖动窗口不会重算观察日，超出价格轴的部分会被裁切。
          </p>
          {[...trend.lines, ...trend.zones].map((item) => (
            <article className="studio-record" key={item.id}>
              <strong>{item.label}</strong>
              {"anchors" in item ? (
                <>
                  {item.anchors.length > 0 && (
                    <small>
                      {item.anchors
                        .map((a) => a.date + " " + num(a.price))
                        .join(" → ")}
                    </small>
                  )}
                  <small>
                    每根变化 {num(item.slope, 4)} · 截至 {item.endDate}
                  </small>
                </>
              ) : (
                <small>
                  {item.anchorDates.join("、") || item.startDate + " 起"} ·{" "}
                  {item.touches} 个转折日
                </small>
              )}
              {item.confirmedOn && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    locateConfirmation(
                      item.confirmedOn!,
                      "anchors" in item
                        ? item.anchors[0]?.date
                        : item.startDate,
                    )
                  }
                >
                  定位确认日 {item.confirmedOn}
                </button>
              )}
            </article>
          ))}
          <p>
            主线近 120 根，影线穿越即失效。近端线近 35 根，容许影线偏离
            0.75%，收盘越线即失效，距收盘超过 15% 不显示。
          </p>
          <p>
            水平区合并近 60 根内、价差不超过 1.5%
            的不同转折日。收盘在区内标为观察区，移出后按相对位置重定支撑或压力。缺档、不可比价格或锚点移出窗口后重新核验。
          </p>
        </details>
      )}
      {groupItems && !trend.events.length ? (
        <p>该窗口没有可核验的穿线记录。</p>
      ) : visible && groups.events ? (
        <>
          <div className="desk-tool-row">
            <strong>穿线记录 · {trend.events.length}</strong>
            {!!trend.events.length && (
              <button
                className="btn small"
                type="button"
                onClick={() => allOld(!every)}
              >
                {every ? "隐藏" : "显示"}全部旧线
              </button>
            )}
          </div>
          {trend.events.map((e, i) => (
            <article
              key={i}
              className="studio-record"
              data-trend-event={i}
              tabIndex={-1}
              aria-current={selected === i}
            >
              <small>
                {e.date} · {num(e.price)}
              </small>
              <strong>
                {i + 1} · {e.label}
              </strong>
              <small>
                {e.confirmedOn ? e.confirmedOn + " 确认 · " : ""}
                {e.line.label}
              </small>
              <div className="desk-layer-actions">
                <button
                  className="btn small"
                  type="button"
                  onClick={() => locate(i)}
                >
                  定位穿线
                </button>
                <button
                  className="btn small"
                  type="button"
                  aria-pressed={old(i)}
                  onClick={() => toggleOld(i, !old(i))}
                >
                  {old(i) ? "隐藏" : "显示"}旧线
                </button>
              </div>
            </article>
          ))}
          {!trend.events.length && <p>该窗口没有可核验的穿线记录。</p>}
        </>
      ) : (
        <p>穿线记录已收起，原先选定的旧线仍保留。</p>
      )}
      <p>
        编号对应穿线记录，细线连回事件日和穿线价。旧线只画到事件日。可在记录里核对盘中穿越、收盘越线和连续两根确认。
      </p>
    </div>
  );
}
export function StudioVolume({
  value: v,
  sector,
  profile,
  switchMode,
  lines,
  toggle,
  actions,
  loading,
}: {
  value: PriceVolumeView | null;
  sector?: boolean;
  profile: PriceVolumeProfile;
  switchMode?: (v: PriceVolumeProfile) => void;
  lines: DeskChartLayer[];
  toggle: (on: boolean) => void;
  actions?: ReactNode;
  loading: boolean;
}) {
  const week = profile === "short_week_v1",
    known = lines.some((l) => l.visible);
  const rows = [
    ["stop", week ? "短线风险线" : "结构失效参考", colors.amber],
    [
      "support",
      week
        ? v?.supportScope === "historical_120"
          ? "历史结构支撑"
          : "近 20 日结构支撑"
        : "结构支撑",
      colors.down,
    ],
    ["resistance", "压力", colors.pink],
    ["breakout", "突破参考", colors.blue],
  ] as const;
  return (
    <div className="desk-tool-stack">
      {switchMode ? (
        <div className="studio-seg" role="group" aria-label="参考模式">
          <button
            type="button"
            aria-pressed={week}
            onClick={() => switchMode("short_week_v1")}
          >
            一周短线
          </button>
          <button
            type="button"
            aria-pressed={!week}
            onClick={() => switchMode("structure")}
          >
            历史结构
          </button>
        </div>
      ) : (
        <strong>历史结构{v ? " · " + v.cycle + " K" : ""}</strong>
      )}
      {v ? (
        <>
          <StudioSwitch
            label="量价参考线"
            note="各价位可去「图层」逐条切换"
            checked={known}
            onChange={toggle}
            disabled={!lines.length}
          />
          <article className="studio-record">
            <strong>{v.signal.label || "参考待核验"}</strong>
            <small>
              {v.referenceDate
                ? v.referenceDate + " · 完整" + v.cycle + " K"
                : "参考日期待核验"}
            </small>
            <small>
              {finite(v.volume.ratio)
                ? "本期量 / 历史均量 " + num(v.volume.ratio) + " 倍"
                : v.volume.reason || "成交量依据不足"}
            </small>
          </article>
          <div>
            {rows.map(([key, label, color]) => {
              const l = v[key],
                layer = lines.find((line) => line.id === "price-volume:" + key);
              return (
                <div key={key} className="studio-level">
                  <div className="desk-tool-row">
                    <span>
                      <i style={{ background: color }} />
                      {label}
                    </span>
                    {layer && (
                      <button
                        className="icon-btn"
                        type="button"
                        aria-label={"切换" + label}
                        aria-pressed={layer.visible}
                        onClick={() => layer.setVisible(!layer.visible)}
                      >
                        {layer.visible ? (
                          <Eye size={15} />
                        ) : (
                          <EyeOff size={15} />
                        )}
                      </button>
                    )}
                  </div>
                  {l ? (
                    <>
                      <div className="desk-tool-row">
                        <b>
                          {num(l.price)} {v.unit}
                        </b>
                        <small>
                          距收盘{" "}
                          <span
                            style={{
                              color: l.distancePct
                                ? l.distancePct > 0
                                  ? colors.up
                                  : colors.down
                                : undefined,
                            }}
                          >
                            {percent(l.distancePct)}
                          </span>
                        </small>
                      </div>
                      <small>
                        {l.source === "short_risk_boundary"
                          ? "风险边界 · " +
                            (v.maxRiskPct == null
                              ? "待核验"
                              : num(v.maxRiskPct) + "%")
                          : "形成 " +
                            (l.formedAt || "—") +
                            " · 确认 " +
                            (l.confirmedOn || "—")}
                      </small>
                    </>
                  ) : (
                    <p>尚无可核参考位</p>
                  )}
                </div>
              );
            })}
          </div>
          {v.supportReason && <p className="studio-note">{v.supportReason}</p>}
          <details>
            <summary>判断依据</summary>
            <p>{v.signal.reason || v.reason || "暂无完整判断依据"}</p>
            <div className="desk-tool-row">
              <span>参考收盘</span>
              <strong>
                {num(v.referencePrice)}
                {sector && v.referencePrice != null && " 点"}
              </strong>
            </div>
            <div className="desk-tool-row">
              <span>ATR</span>
              <strong>{num(v.atr.value, 4)}</strong>
            </div>
            {v.atr.reason && <p>{v.atr.reason}</p>}
            <div className="desk-tool-row">
              <span>均量区间</span>
              <strong>
                {v.volume.start || "—"} 至 {v.volume.end || "—"}
              </strong>
            </div>
            <div className="desk-tool-row">
              <span>{sector ? "前 20 期均量" : "上期均量"}</span>
              <strong>
                {num(v.volume.mean)} {v.volume.unit}
              </strong>
            </div>
            <p>{v.notice || v.reason || "按最近完整周期读取。"}</p>
            <p>
              {sector
                ? "参考位按板块指数点位计算，只用于本图观察。"
                : "参考位按本图计算。正式提醒核验使用事前已保存的基准。"}
            </p>
          </details>
        </>
      ) : (
        <p>
          {loading ? "正在核对量价…" : "当前标的或周期暂无可核验的量价参考。"}
        </p>
      )}
      {actions}
    </div>
  );
}
