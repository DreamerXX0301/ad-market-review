import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { marketPageLink } from "../../components/marketViewDate";
import { integer, num } from "../../lib/format";
import { BreadthBar, DataRows, Fold, Note } from "./Prototype";
import { count, coverageText, shareText, signed } from "./moodData";
import type { MoodDay, MoodReport } from "./moodCycle";

type Props = { report: MoodReport };
const dateLink = (day: string, date: string) =>
  day === date ? (
    <b>{date}</b>
  ) : (
    <a className="link" href={marketPageLink("emotion", date)}>
      {date}
    </a>
  );
const iceLabel = (r: MoodDay) =>
  r.ice == null ? r.reason || "待核验" : r.ice ? "冰点" : "非冰点";
const tone = (value: number | null) =>
  value == null ? "meta" : value > 0 ? "up" : value < 0 ? "dn" : "flat";

function HeatDays({ report: m, open }: Props & { open: () => void }) {
  const items = m.history.slice(-20);
  const [pinned, pin] = useState(m.day);
  const [hover, preview] = useState("");
  const current = items.find((r) => r.date === (hover || pinned)) ?? m.today;
  const past = current.date !== m.day;
  function navigate(event: KeyboardEvent<HTMLButtonElement>, i: number) {
    const next = {
      ArrowLeft: i - 1,
      ArrowRight: i + 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next == null) return;
    event.preventDefault();
    if (items[next]) {
      const bars =
        event.currentTarget.parentElement?.querySelectorAll("button");
      bars?.[next]?.focus();
      preview("");
      pin(items[next].date);
    }
  }
  return (
    <section className="card mood-history" data-desk-section="沪深上涨占比">
      <div className="mood-heading">
        <h2>
          沪深上涨占比 <small>近 {items.length} 日</small>
        </h2>
        <span className="mood-ice-key">冰点</span>
        <button type="button" className="link" onClick={open}>
          广度历史 <ChevronRight size={14} />
        </button>
      </div>
      <div className="mood-chart">
        <div className="mood-axis" aria-hidden="true">
          {[60, 35].map((n) => (
            <span key={n} style={{ bottom: n + "%" }}>
              {n}
            </span>
          ))}
        </div>
        <div
          className="heatdays"
          role="group"
          aria-label="沪深广度，点击固定读数，方向键逐日查看"
          onPointerLeave={() => preview("")}
        >
          {items.map((r, i) => {
            const label =
              r.date + " 上涨占比 " + shareText(r.share) + "　" + iceLabel(r);
            return (
              <button
                type="button"
                key={r.date}
                title={label}
                className={"heatitem" + (r.date === current.date ? " on" : "")}
                aria-label={label}
                aria-pressed={r.date === pinned}
                tabIndex={r.date === pinned ? 0 : -1}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") preview(r.date);
                }}
                onFocus={(e) => {
                  if (e.currentTarget.matches(":focus-visible"))
                    preview(r.date);
                }}
                onBlur={() => preview("")}
                onClick={() => {
                  pin(r.date);
                  preview("");
                }}
                onKeyDown={(e) => navigate(e, i)}
              >
                <span
                  className="heatbar"
                  data-ice={r.ice === true}
                  data-unknown={r.ice == null}
                >
                  {r.share != null ? (
                    <i style={{ height: r.share + "%" }} />
                  ) : (
                    "—"
                  )}
                </span>
                <small>{r.date.slice(8)}</small>
              </button>
            );
          })}
        </div>
      </div>
      <div className="banner-stat" aria-live="polite">
        <span>
          {past && current.date === pinned ? (
            <a
              className="link"
              aria-label={"切至该日 " + current.date}
              href={marketPageLink("emotion", current.date)}
            >
              {current.date} ↗
            </a>
          ) : (
            current.date
          )}
          <b>　{shareText(current.share)}</b>
          {current.ice && <b className="mood-ice"> 冰点</b>}
        </span>
        {current.share == null ? (
          <span>{current.reason}</span>
        ) : (
          <span>
            涨 <b className="up">{integer(current.up)}</b> · 平{" "}
            {integer(current.flat)} · 跌{" "}
            <b className="dn">{integer(current.down)}</b>
          </span>
        )}
      </div>
    </section>
  );
}

function dayNote({ today, stage, change }: MoodReport) {
  if (today.gap) return today.gap;
  const changeText =
    change == null
      ? "前日家数待核"
      : change === 0
        ? "上涨家数与前日相同"
        : "上涨较前日" +
          (change > 0 ? "多 " : "少 ") +
          integer(Math.abs(change)) +
          " 家";
  // Explain the server's observed stage. This label never decides a stage.
  switch (stage?.code) {
    case "ebb":
      return changeText + " · 温度跌破 60";
    case "repair":
      return changeText + " · 温度越过 35";
    case "ice":
      return "温度 ≤15 · 上涨不足 500 家";
    case "climax":
      return "温度 ≥85 · 广度与涨跌停样本达标";
    case "broad_rise":
      return "温度 ≥60 · 上涨至少 3,000 家";
    default:
      return changeText;
  }
}

function Daily({ report: m }: Props) {
  const { today: r, delta, stage, prior } = m;
  return (
    <section className="card mood-daily" data-desk-section="沪深温度">
      <div className="mood-heading">
        <h2>沪深温度</h2>
        <span className={"tag" + (stage ? " amber" : "")}>
          单日 · {stage?.label || "待核验"}
        </span>
      </div>
      <div className="mood-temperature">
        <strong>{num(r.share, 1)}</strong>
        {delta != null && prior ? (
          <span
            title={"前一交易日 " + prior.date + " 温度 " + num(prior.share, 2)}
          >
            {prior.date.slice(5)} 为 {num(prior.share, 1)}{" "}
            <b className={tone(delta)}>{signed(delta)} 个百分点</b>
          </span>
        ) : (
          <small>相邻变化待核</small>
        )}
      </div>
      {r.share != null ? (
        <>
          <BreadthBar
            counts={{
              up: r.up!,
              flat: r.flat!,
              down: r.down!,
              valid: r.valid!,
            }}
          />
          <div className="mood-daily-detail">
            <span>
              可比 {integer(r.valid)} 只 · {integer(r.unknown)} 只未知
            </span>
            <span title={m.outlook?.temperature?.universe_upper_bound_scope}>
              {m.outlook?.temperature?.universe_expected_known
                ? "可比率"
                : "保守可比率"}{" "}
              {coverageText(r.coverage, 1)}
            </span>
          </div>
          <p className="mood-note" title={stage?.reasons?.[0]}>
            {dayNote(m)}
          </p>
        </>
      ) : (
        <p className="mood-gap">
          {m.day} · {r.reason || "沪深广度待核"}。
          {count(m.breadth?.unknown) && (
            <>涨跌未知 {integer(m.breadth?.unknown)} 只。</>
          )}
        </p>
      )}
    </section>
  );
}

export function MoodOverview({
  report: m,
  open,
  children,
}: Props & { open: (key: "stage" | "history") => void; children?: ReactNode }) {
  const {
    current: { path, boards, rows },
    evidence,
  } = m;
  return (
    <div className="mood-top">
      <Daily report={m} />
      <section className="card mood-period" data-desk-section="情绪周期">
        <div className="mood-heading">
          <h2>
            情绪周期 <small>近 5 日</small>
          </h2>
          <button type="button" className="link" onClick={() => open("stage")}>
            阶段判定 <ChevronRight size={14} />
          </button>
        </div>
        <div className="mood-phase">
          <strong>{path?.label || "暂不判断"}</strong>
          <span
            className={
              "tag" +
              (evidence.conflicts.length
                ? " amber"
                : evidence.status === "多项同向"
                  ? " blue"
                  : "")
            }
          >
            {evidence.status}
          </span>
          {path && m.previousWindow.path && (
            <small title={"截至 " + m.previous + " 的五日广度"}>
              前日 {m.previousWindow.path.label}
            </small>
          )}
        </div>
        <div className="mood-strip" aria-label="五日沪深温度">
          {rows.map((r) => (
            <span key={r.date} title={r.date + " · " + (r.gap || iceLabel(r))}>
              <small>{r.date.slice(5)}</small>
              <b
                data-band={
                  r.gap || r.share == null
                    ? "missing"
                    : r.ice
                      ? "ice"
                      : r.share >= 60
                        ? "high"
                        : r.share <= 35
                          ? "low"
                          : "mid"
                }
              >
                {r.gap ? "—" : num(r.share, 1)}
              </b>
            </span>
          ))}
        </div>
        <p className="mood-note">
          {path
            ? path.reason + " · " + (boards?.label || "封板待核")
            : evidence.gaps[0]}
        </p>
        <p className="mood-contrast">
          {!path
            ? "仅列可核验的读数，缺日不递补"
            : evidence.conflicts[0] ||
              evidence.gaps[0] ||
              (evidence.status === "多项同向"
                ? "广度、封板、指数与昨板反馈同向"
                : "广度、封板、指数与昨板反馈未同向")}
        </p>
      </section>
      {children}
      <HeatDays
        key={m.day + m.snapshot}
        report={m}
        open={() => open("history")}
      />
    </div>
  );
}

export function MoodHistory({ report: m }: Props) {
  const e = m.legacy,
    source = m.sentiment?.provenance;
  return (
    <>
      <Note>
        沪深上涨占比以涨、平、跌家数合计为分母，不含北交所。冰点需可比率达到
        80%、上涨少于 500 家且温度不高于 15。点击日期切换盘面。
      </Note>
      <DataRows
        caption="沪深广度历史"
        heads={[
          "日期",
          "上涨占比",
          "上涨家数",
          "下跌家数",
          "平盘",
          "未知",
          "已观察",
          "可比率",
          "冰点核验",
        ]}
        initialOrder={{ column: 0, direction: "desc" }}
        align={{ 0: "left", 8: "left" }}
        sortBy={[
          (r) => r.date,
          (r) => r.share,
          (r) => r.up,
          (r) => r.down,
          (r) => r.flat,
          (r) => r.unknown,
          (r) => r.observed,
          (r) => r.coverage,
          (r) => (r.ice == null ? null : Number(r.ice)),
        ]}
        rows={m.history}
        size={20}
        rowKey={(r) => r.date}
        cells={(r) => [
          dateLink(m.day, r.date),
          shareText(r.share),
          <span className="up">{integer(r.up)}</span>,
          <span className="dn">{integer(r.down)}</span>,
          integer(r.flat),
          integer(r.unknown),
          integer(r.observed),
          coverageText(r.coverage),
          <span className={r.ice ? "mood-ice" : "meta"}>{iceLabel(r)}</span>,
        ]}
      />
      <Fold title="旧版广度观察" meta={e?.cycle || "待核"}>
        <div className="pad stack">
          <p>
            {e?.breadth_state}　{e?.phase_reason}
          </p>
          <dl className="dl">
            <dt>当日温度 / 前日温度</dt>
            <dd>
              {num(e?.temperature, 1)} / {num(e?.previous_temperature, 1)}
            </dd>
            <dt>参考线</dt>
            <dd>上涨家数 500 / 3,000</dd>
            <dt>旧版规则</dt>
            <dd>{e?.model || "待核"}</dd>
            <dt>三轴输入版本</dt>
            <dd>{source?.input_fingerprint || "待核"}</dd>
            <dt>计算时间</dt>
            <dd>{source?.computed_at || "未登记"}</dd>
          </dl>
          {Array.isArray(e?.rules) &&
            e.rules.map((rule: { phase: string; rule: string }) => (
              <p key={rule.phase}>
                <b>{rule.phase}　</b>
                {rule.rule}
              </p>
            ))}
          <p className="sub">
            {source?.label}　{source?.notice}
          </p>
        </div>
      </Fold>
    </>
  );
}

export function MoodCycleEvidence({ report: m }: Props) {
  const { current, previousWindow, evidence } = m;
  const rows = m.days.map((day, i) => {
    const r = current.rows.find((row) => row.date === day.date) || day;
    const prior = m.days[i - 1];
    const delta =
      !r.gap && prior && !prior.gap && r.share != null && prior.share != null
        ? r.share - prior.share
        : null;
    return { ...r, delta };
  });
  return (
    <>
      <div className="spread">
        <h3>
          五日周期 · {current.path?.label || "暂不判断"}　
          {current.boards?.label || "封板待核"}
        </h3>
        <span className="tag">证据一致性 · {evidence.status}</span>
      </div>
      <p>
        截至 {m.previous || "前日待核"} 的五日窗口为
        {previousWindow.path?.label || "待核验"}，
        {previousWindow.boards?.label || "封板待核"}。
        {current.path?.reason ||
          "本期广度不足五个连续可比交易日，无法确认转变。"}
      </p>
      {evidence.conflicts.length > 0 && (
        <Note warm>{evidence.conflicts.join("　")}</Note>
      )}
      {evidence.gaps.length > 0 && (
        <Note warm>缺口　{evidence.gaps.join(" · ")}</Note>
      )}
      <DataRows
        caption="情绪周期逐日依据"
        heads={[
          "交易日",
          "沪深温度",
          "变化 (点)",
          "上涨家数",
          "可比率",
          "冰点",
          "炸板 / 触板",
          "炸板率",
        ]}
        align={{ 0: "left", 5: "center" }}
        initialOrder={{ column: 0, direction: "asc" }}
        rows={rows}
        rowKey={(r) => r.date}
        sortBy={[
          (r) => r.date,
          (r) => r.share,
          (r) => r.delta,
          (r) => r.up,
          (r) => r.coverage,
          (r) => (r.ice == null ? null : Number(r.ice)),
          (r) => r.broken,
          (r) => r.rate,
        ]}
        cells={(r) => [
          <>
            {dateLink(m.day, r.date)}
            {rows.length === 6 && r.date === rows[0].date && (
              <small> 前置</small>
            )}
          </>,
          num(r.share),
          <span className={tone(r.delta)}>{signed(r.delta, 2)}</span>,
          integer(r.up),
          coverageText(r.coverage),
          <span title={r.gap || undefined} className={r.ice ? "mood-ice" : ""}>
            {r.ice == null ? "待核" : r.ice ? "是" : "否"}
          </span>,
          <span title={r.boardGap || undefined}>
            {r.rate == null
              ? "—"
              : integer(r.broken) + " / " + integer(r.touch)}
          </span>,
          shareText(r.rate),
        ]}
      />
      <div className="mood-window-pairs">
        {(
          [
            ["沪深温度", current.path],
            ["炸板率", current.boards],
          ] as const
        ).map(([label, series]) => (
          <div key={label}>
            <b>{label}</b>
            {series ? (
              <>
                <span>
                  前三日均值 {num(series.early)}
                  {label === "炸板率" && "%"}
                </span>
                <span>
                  后两日均值 {num(series.recent)}
                  {label === "炸板率" && "%"}
                </span>
                <strong>{signed(series.delta, 2)} 个百分点</strong>
              </>
            ) : (
              <span>连续五日资料不足</span>
            )}
          </div>
        ))}
      </div>
      <Fold title="五日观察规则" meta="仅回看 · 不预测">
        <div className="pad stack">
          <p>
            每次只看截至观察日的 5
            个严格交易日。前置日只用于前一窗口和相邻变化。按日等权，统计使用未四舍五入的原值。
          </p>
          <p>
            沪深温度 ≤35 为低区，≥60
            为高区。先检查最近两日连续冰点、当日再现冰点，再看相邻高低区直接切换是否至少两次。满足时分别记为连续冰点、再现冰点、宽幅震荡。
          </p>
          <p>
            否则，最近两日同在高区或低区、且前三日也有同区读数，记高位或低位延续。后两日均值较前三日相差至少
            15 点，两日都高于前三日均值且越过 35 才算回升，反向均低于均值且跌破
            60
            才算回落。前三日均值本身在低区或高区时，分别称低位修复或高位降温。其余方向未定。
          </p>
          <p>
            同源触板样本的日炸板率按相同窗口比较，降低至少 5
            个百分点记封板改善，升高至少 5
            个百分点记封板转弱。缺日、分母为零或范围不符则待核验。炸板率与沪深温度的分母各自独立。
          </p>
          <p>
            以五日广度和封板变化为主，再核对四指数严格窗口、昨日涨停队列的当日价格反馈及成交额可比性。有明确相反证据先列分歧，缺证单列。仅资料齐全且四项方向都一致才标多项同向。量能只说明活跃度。证据一致性不代表胜率或未来走势，也不调整任何开仓条件。
          </p>
        </div>
      </Fold>
    </>
  );
}
