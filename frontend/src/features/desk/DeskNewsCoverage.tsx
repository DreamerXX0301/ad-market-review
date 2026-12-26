import { useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  CirclePause,
  Clock3,
  History,
  Radio,
} from "lucide-react";
import { Seg } from "./Prototype";
import {
  phaseNames,
  type NewsStatus,
  type TimelinePage,
  type Range,
} from "./newsTimeline";

function short(iso: string, date = "") {
  return (
    (date === iso.slice(0, 10)
      ? ""
      : iso.slice(5, 10).replace("-", "/") + " ") + iso.slice(11, 16)
  );
}

// Source receipts cover (start, end]. The public API reports Beijing time
// with second precision. Display both included seconds, also at midnight.
function span(r: Range) {
  const start = new Date(
    Date.parse(r.start) + 8 * 3600000 + 1000,
  ).toISOString();
  const end = r.end;
  const clock = (s: string) => s.slice(11, s.slice(17, 19) === "00" ? 16 : 19);
  const day = (s: string) => s.slice(5, 10).replace("-", "/") + " ";
  return (
    day(start) +
    clock(start) +
    " – " +
    (start.slice(0, 10) === end.slice(0, 10) ? "" : day(end)) +
    clock(end)
  );
}
function Ranges({
  name,
  ranges,
  empty,
  warm = false,
}: {
  name: string;
  ranges: Range[];
  empty?: string;
  warm?: boolean;
}) {
  if (!ranges.length && !empty) return null;
  return (
    <div className="news-range">
      <b className={warm && ranges.length ? "warn" : ""}>{name}</b>
      {ranges.length ? (
        ranges.map((r) => <span key={r.start}>{span(r)}</span>)
      ) : (
        <span className="meta">{empty}</span>
      )}
    </div>
  );
}

function Today({
  info,
  settings,
  recovery,
}: {
  info: NewsStatus;
  settings: () => void;
  recovery: (batch?: number) => void;
}) {
  const { enabled } = info.settings;
  const Icon = !enabled ? CirclePause : info.reason ? Clock3 : Radio;
  const checked = info.verified_until && short(info.verified_until, info.today);
  const delayed = !!info.reason;
  const pending = info.pending.length;
  const batch = info.recovery?.batch_id;
  const stopped = info.expired.length + info.exhausted.length;
  return (
    <>
      <div className="news-lead">
        <Icon
          size={17}
          className={delayed ? "warn" : "news-online"}
          aria-hidden
        />
        <b>
          {!enabled
            ? "滚动收录已关闭"
            : info.reason ||
              (checked ? "快讯已查至 " + checked : "等待首次核验")}
        </b>
        {!enabled ? (
          <span className="meta">
            {info.settings.source_authorized === true
              ? "三档快讯采集已开启"
              : info.settings.source_authorized === false
                ? "三档快讯采集未开启"
                : "三档快讯采集状态待核验"}
          </span>
        ) : (
          <>
            <span className="meta">
              {phaseNames[info.phase]} · 每 {info.interval_minutes} 分钟
            </span>
            {delayed && checked && (
              <span className="meta">上次核验 {checked}</span>
            )}
            {info.next_at && info.settings.source_authorized === true && (
              <span className="meta">
                预计 {short(info.next_at, info.today)} 再查
              </span>
            )}
          </>
        )}
      </div>
      {!enabled ? (
        <button type="button" className="link" onClick={settings}>
          查看采集设置 <ArrowRight size={14} />
        </button>
      ) : (
        <div className="news-progress">
          {pending > 0 && (
            <span className="tag amber">
              {delayed ? "等待补收" : "补收中"} · {pending} 段
            </span>
          )}
          {pending === 1 && (
            <span className="meta">{span(info.pending[0])} 待补</span>
          )}
          {stopped > 0 && (
            <span className="tag amber">
              {info.expired.length && !info.exhausted.length
                ? "超出 7 天续收范围 · " + stopped + " 段"
                : "有 " + stopped + " 段缺口"}
            </span>
          )}
          {info.recovery && (
            <>
              <button type="button" className="link" onClick={() => recovery()}>
                {!pending && !stopped ? "补收完成 · " : "已补收 "}
                {info.recovery.count} 条 <ArrowRight size={14} />
              </button>
              {batch != null && (
                <button
                  type="button"
                  className="link"
                  onClick={() => recovery(batch)}
                >
                  查看本批 {info.recovery.batch_count} 条
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

const lenses = [
  ["known", "当时已知"],
  ["late", "含事后补收"],
] as const;
export function NewsCoverage({
  info,
  page,
  brief,
  late,
  setLate,
  settings,
  recovery,
}: {
  info: NewsStatus;
  page: TimelinePage | null;
  brief: boolean;
  late: boolean;
  setLate: (value: boolean) => void;
  settings: () => void;
  recovery: (batch?: number) => void;
}) {
  const [expanded, toggle] = useState(false);
  const live = info.date === info.today;
  const behind = page?.late_count ?? 0;
  const showCoverage = live || !brief;
  const recent =
    info.last_attempt_at && short(info.last_attempt_at, info.today);
  const title = live ? "收录状态" : "历史消息范围";
  const stillMissing = (ranges?: Range[]) =>
    ranges?.some((range) =>
      page?.gaps.some(
        (gap) =>
          Date.parse(range.start) < Date.parse(gap.end) &&
          Date.parse(range.end) > Date.parse(gap.start),
      ),
    );
  const warnings =
    !live && !brief && page
      ? [
          stillMissing(info.expired) && "部分时段已超出 7 天续收范围",
          stillMissing(info.exhausted) && "部分时段多次未核验，已停止重试",
          stillMissing(info.pending) && "部分时段仍待补收",
        ].filter(Boolean)
      : [];
  const hint = brief
    ? "简报只显示本档当时已知的内容"
    : behind
      ? late
        ? "已计入 " + behind + " 条事后收录或更正"
        : "另有 " + behind + " 条在观察日之后收录或更正"
      : page?.reason || (page ? "仅显示已留存的快讯" : "正在读取本地快讯…");
  return (
    <section className="card news-checks" aria-label={title}>
      <div className="news-checkline">
        {live ? (
          <Today info={info} settings={settings} recovery={recovery} />
        ) : (
          <>
            <div className="news-lead">
              <History size={17} aria-hidden />
              <b>
                {late && !brief
                  ? "按原文日期查看"
                  : "截至 " + info.date.slice(5).replace("-", "/") + " 23:59"}
              </b>
              <span className="meta">{hint}</span>
            </div>
            {!brief && (
              <Seg
                label="历史消息口径"
                value={late ? "late" : "known"}
                items={lenses}
                onChange={(k) => setLate(k === "late")}
              />
            )}
            <a className="link" href="#news-events">
              回到今天 <ArrowRight size={14} />
            </a>
          </>
        )}
        {showCoverage && (
          <button
            type="button"
            className="plain news-coverage-toggle"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            覆盖详情
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        )}
      </div>
      {!!warnings.length && (
        <p className="news-hint warn" role="status">
          {warnings.join("。")}。展开覆盖详情可查起止时间。
        </p>
      )}
      {showCoverage && expanded && (
        <div className="news-ranges">
          <div className="spread wrap">
            <b>
              {live
                ? "快讯收录进度"
                : info.date + " · " + (late ? "含事后补收" : "当时已知")}
            </b>
            <span className="meta">
              {live && recent ? "最近检查 " + recent + " · " : ""}北京时间
            </span>
          </div>
          <div className="news-range-grid">
            {live ? (
              <>
                <Ranges
                  name="最近核验"
                  ranges={info.verified}
                  empty="尚无滚动收录回执"
                />
                <Ranges
                  name="待补时段"
                  ranges={info.pending}
                  warm
                  empty="暂无已登记的待补区间"
                />
                <Ranges name="已超出 7 天续收范围" ranges={info.expired} warm />
                <Ranges
                  name="多次未核验，已停止重试"
                  ranges={info.exhausted}
                  warm
                />
              </>
            ) : null}
            {!brief && page && (
              <>
                <Ranges
                  name="当前列表已核验"
                  ranges={page.verified}
                  empty="尚无完整区间回执"
                />
                <Ranges
                  name="当前列表未核验"
                  ranges={page.gaps}
                  warm
                  empty={
                    page.coverage_complete
                      ? "当前范围已完整核验"
                      : "暂无可核验的完整区间"
                  }
                />
              </>
            )}
          </div>
          <div className="spread wrap">
            <p className="meta">
              {live && info.continuous_until && (
                <>从跟踪起点连续覆盖至 {short(info.continuous_until)}。 </>
              )}
              {live && info.last_reason ? info.last_reason + "。 " : ""}
              {page?.reason && !brief ? page.reason + "。 " : ""}
              只读本地记录，未核验时段仍可能有消息。
            </p>
            <button type="button" className="link" onClick={settings}>
              采集设置 <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
