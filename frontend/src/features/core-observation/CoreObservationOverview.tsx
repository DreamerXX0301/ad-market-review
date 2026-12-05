import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { num, percent } from "../../lib/format";
import { CoreStatusMark } from "./CoreSemanticText";
import { finite, record, rows, text } from "./coreObservationPresentation";
import type {
  CoreObservationOverview as Overview,
  CoreOverviewItem,
  CorePrimaryJudgment,
} from "./coreObservationApi";

const columns = [
  "上一交易日候选",
  "09:25 竞价对照",
  "盘中承接或突破",
  "下一交易日核验",
];
const boardLabels: Record<string, string> = {
  sealed: "正式封板",
  broken: "正式炸板",
  limit_down: "正式跌停",
  none: "当日无正式涨跌停或炸板",
};
const nextLabels = {
  waiting_close: "待正式收盘",
  missing_projection: "正式收盘已发布 · 核心条件缺档",
  missing_quote: "本股正式收盘报价缺档",
  calendar_unknown: "下一交易日待核验",
  ready: "按同日正式收盘复核",
};
const compactShared: Partial<Record<CorePrimaryJudgment["scenario"], string>> =
  {
    repair_holding: "完整收盘高于此价保留，等于或低于此价失效",
    strength_continuation: "完整收盘高于此价保留，等于或低于此价失效",
    risk_defense: "连续两日收盘均高于此价与同锚 MA10，才重评风险",
    stabilization_watch:
      "低点守住此价且收盘改善，保留观察。低点再跌破此价，取消观察",
  };
const chinaClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function Quote({ price, pct }: { price: number; pct?: number | null }) {
  return (
    <span className="core-overview-quote">
      {num(price)} 元
      {finite(pct) ? (
        <span
          data-tone={pct > 0 ? "positive" : pct < 0 ? "negative" : "unknown"}
        >
          {percent(pct)}
        </span>
      ) : (
        <span data-tone="unknown">涨幅待核</span>
      )}
    </span>
  );
}

export function CoreJudgmentConditions({
  judgment,
  compact = false,
}: {
  judgment: CorePrimaryJudgment;
  compact?: boolean;
}) {
  const key = judgment.key_condition;
  const defense = judgment.invalidation;
  const holding = ["repair_holding", "strength_continuation"].includes(
    judgment.scenario,
  );
  const shared = finite(key.price) && key.price === defense.price;
  const compactText = compact ? compactShared[judgment.scenario] : undefined;
  if (shared) {
    const withoutPrice = (value: string) =>
      value.replace(/\d+(?:,\d{3})*(?:\.\d+)?\s*元/g, (matched) =>
        num(Number.parseFloat(matched.replaceAll(",", ""))) === num(key.price)
          ? "此价"
          : matched,
      );
    return (
      <div className="core-shared-condition">
        <strong>
          {holding ? "保持 / 失效" : "观察 / 证伪"} · {num(key.price)} 元
        </strong>
        {compactText ? (
          <span>{compactText}</span>
        ) : (
          <>
            <span>{withoutPrice(key.text)}</span>
            <span>{withoutPrice(defense.text)}</span>
          </>
        )}
      </div>
    );
  }
  if (compact && !finite(key.price) && !finite(defense.price)) {
    return (
      <span>
        {judgment.scenario === "unverified"
          ? "可比日线与阶段证据待核"
          : key.text}
      </span>
    );
  }
  return (
    <>
      {(
        [
          [holding ? "关键保持位" : "关键触发位", key],
          ["失效 / 防守位", defense],
        ] as const
      )
        .filter(([, condition]) => finite(condition.price) || condition.text)
        .map(([label, condition]) => (
          <div
            key={label}
            title={
              condition.reference_date
                ? `参照形成日 ${condition.reference_date}`
                : undefined
            }
          >
            <span>{label}</span>
            {finite(condition.price) && (
              <strong>{num(condition.price)} 元</strong>
            )}
            {condition.text && <small>{condition.text}</small>}
          </div>
        ))}
    </>
  );
}

function OverviewRow({
  item,
  date,
  open,
  onToggle,
  children,
}: {
  item: CoreOverviewItem;
  date: string;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const { auction, intraday, next, setup } = item;
  const normalRatio = setup?.normal_volume_ratio;
  const pressure = record(setup?.pressure);
  const defense = record(setup?.defense);
  const board = item.board_state ? boardLabels[item.board_state] : "";
  const historicalReference =
    auction.reference_state === "historical_reference" &&
    finite(auction.lower_pct) &&
    finite(auction.upper_pct);
  return (
    <li className="core-overview-item" data-open={open}>
      <div className="core-overview-grid">
        <div className="core-overview-cell">
          <span className="core-overview-mobile-label">
            {columns[0]} · {item.quote.date}
          </span>
          <div className="core-overview-name">
            <button
              type="button"
              ref={trigger}
              aria-expanded={open}
              aria-controls={id}
              aria-label={`${item.name} ${item.instrument_id} · 依据与图表`}
              onClick={onToggle}
            >
              {item.name} <ChevronDown size={15} aria-hidden="true" />
            </button>
            <span>{item.instrument_id}</span>
          </div>
          <Quote price={item.quote.price} pct={item.quote.change_pct} />
          <strong>{text(setup?.label) || item.label}</strong>
          {finite(normalRatio) ? (
            <span>较一字段前常态交易日中位成交量 {num(normalRatio)} 倍</span>
          ) : setup?.kind === "pullback_levels" ? (
            <>
              <span>
                前高 {num(pressure.price)} 元 · 防守 {num(defense.price)} 元
              </span>
              <small>{text(setup.breakout_status)}</small>
            </>
          ) : (
            <span className="core-overview-reason">{item.reason}</span>
          )}
          {board && item.board_state !== "none" && (
            <small>
              {board}
              {item.board_count === 1
                ? " · 首板"
                : item.board_count
                  ? ` · ${item.board_count}连板`
                  : ""}
            </small>
          )}
        </div>
        <div className="core-overview-cell">
          <span className="core-overview-mobile-label">
            {columns[1]} · {date}
          </span>
          <CoreStatusMark
            tone={
              auction.state === "compared"
                ? "info"
                : auction.state === "not_comparable"
                  ? "caution"
                  : "unknown"
            }
          >
            {auction.label}
          </CoreStatusMark>
          {finite(auction.price) && (
            <Quote price={auction.price} pct={auction.change_pct} />
          )}
          {historicalReference ? (
            <small>
              同股同类参考 {percent(auction.lower_pct)} 至{" "}
              {percent(auction.upper_pct)} · {auction.sample_count} 例
            </small>
          ) : (
            auction.plan_id && (
              <small>
                同股同类历史样本 {auction.sample_count} 例 · 区间待核
              </small>
            )
          )}
          {auction.generated_date === date && <small>当日盘前冻结</small>}
          {auction.reason && <small>{auction.reason}</small>}
        </div>
        <div className="core-overview-cell">
          <span className="core-overview-mobile-label">
            {columns[2]} · {date}
          </span>
          <CoreStatusMark
            tone={
              intraday.state === "invalidated"
                ? "negative"
                : intraday.state === "watching"
                  ? "info"
                  : intraday.state === "review"
                    ? "caution"
                    : "unknown"
            }
          >
            {intraday.label}
          </CoreStatusMark>
          {finite(intraday.price) && (
            <span>
              {intraday.slot}{" "}
              {intraday.clock_quality === "batch_time_only"
                ? "采样档"
                : "报价档"}{" "}
              · <Quote price={intraday.price} pct={intraday.change_pct} />
            </span>
          )}
          {intraday.reference && (
            <small>
              {intraday.reference.source} {num(intraday.reference.price)} 元
              {intraday.confirmed_window &&
                ` · ${intraday.confirmed_window} 两档核验`}
            </small>
          )}
          {intraday.reason && <small>{intraday.reason}</small>}
        </div>
        <div className="core-overview-cell">
          <span className="core-overview-mobile-label">
            {columns[3]}
            {next.date && ` · ${next.date}`}
          </span>
          <CoreStatusMark tone={next.state === "ready" ? "info" : "unknown"}>
            {nextLabels[next.state]}
          </CoreStatusMark>
          {next.close && (
            <span>
              {next.close.date} 收盘 ·{" "}
              <Quote price={next.close.price} pct={next.close.change_pct} />
            </span>
          )}
          {next.judgment && (
            <CoreJudgmentConditions judgment={next.judgment} compact />
          )}
          {next.conditional && (
            <details className="core-overview-conditional">
              <summary>{item.quote.date} 条件预案</summary>
              <CoreJudgmentConditions judgment={next.conditional} compact />
            </details>
          )}
        </div>
      </div>
      <div id={id} hidden={!open} className="core-overview-evidence">
        {open && (
          <>
            <div className="core-overview-evidence-heading">
              <strong>
                {item.name} · {date} 观察证据
              </strong>
              <button
                type="button"
                className="core-text-button"
                onClick={() => {
                  onToggle();
                  trigger.current?.focus();
                }}
              >
                收起并返回候选
              </button>
            </div>
            <ul>
              <li>
                {item.quote.date} 正式收盘依据 · {item.reason}
              </li>
              {finite(item.volume_ratio_median5) && (
                <li>
                  依据日前 5 个交易日成交量中位数口径 ·{" "}
                  {num(item.volume_ratio_median5)} 倍
                </li>
              )}
              {setup?.kind === "board_divergence" && (
                <li>
                  可比常态交易日 ·{" "}
                  {rows(setup.normal_days)
                    .map(
                      (row) =>
                        `${text(row.date)} ${num(row.volume_shares, 0)} 股`,
                    )
                    .join("、")}
                </li>
              )}
              {setup?.kind === "pullback_levels" && (
                <li>
                  前高形成 {text(pressure.date)} · 防守位形成{" "}
                  {text(defense.date)} · {text(setup.breakout_status)}
                </li>
              )}
              {auction.generated_at_ms && (
                <li>
                  竞价参考冻结于 {chinaClock.format(auction.generated_at_ms)}
                  （北京时间） · {auction.plan_id}
                </li>
              )}
              {auction.source_snapshot_id && (
                <li>
                  终态来源 {auction.source_snapshot_id} · SHA{" "}
                  {auction.source_sha256}
                </li>
              )}
              {intraday.sample_id && (
                <li>
                  5 分钟计划 {intraday.session_plan_id} · 采样{" "}
                  {intraday.sample_id} · SHA {intraday.source_sha256}
                </li>
              )}
              {intraday.confirmation && (
                <li>
                  收口证据 ·{" "}
                  {rows(intraday.confirmation.windows)
                    .map(
                      (window) =>
                        `${text(window.window_end)} ${num(window.close_5m)} 元`,
                    )
                    .join("、")}
                </li>
              )}
              {board && <li>正式板况 · {board}</li>}
              {next.snapshot_id && <li>同日正式收盘投影 {next.snapshot_id}</li>}
            </ul>
            {next.judgment && (
              <details className="core-overview-conditional">
                <summary>{next.basis_date} 收盘核验条件</summary>
                <CoreJudgmentConditions judgment={next.judgment} />
              </details>
            )}
            {children}
          </>
        )}
      </div>
    </li>
  );
}

export default function CoreObservationOverview({
  overview,
  renderDetails,
}: {
  overview: Overview;
  renderDetails: (item: CoreOverviewItem) => ReactNode;
}) {
  const [openId, setOpenId] = useState("");
  const { basis_date: basis, date, next_trade_date: next } = overview;
  const dates = [basis, date, date, next];
  return (
    <section className="core-overview" aria-label="前日候选与当日核验">
      <header className="core-overview-header">
        <h2>前日候选与当日核验</h2>
        <span>
          {date} 观察{basis && ` · ${basis} 正式收盘依据`}
        </span>
      </header>
      {overview.items.length ? (
        <>
          <div
            className="core-overview-grid core-overview-column-headings"
            aria-hidden="true"
          >
            {columns.map((label, i) => (
              <div key={label}>
                <strong>{label}</strong>
                <span>{dates[i] || "交易日待核验"}</span>
              </div>
            ))}
          </div>
          <ul className="core-overview-list">
            {overview.items.map((item) => (
              <OverviewRow
                key={item.candidate_id}
                item={item}
                date={date}
                open={openId === item.candidate_id}
                onToggle={() =>
                  setOpenId(
                    openId === item.candidate_id ? "" : item.candidate_id,
                  )
                }
              >
                {openId === item.candidate_id && renderDetails(item)}
              </OverviewRow>
            ))}
          </ul>
        </>
      ) : (
        <p className="core-overview-empty" role="status">
          {overview.reason}
        </p>
      )}
    </section>
  );
}
