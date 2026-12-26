import { CalendarDays } from "lucide-react";
import "./MarketDateNotice.css";

export default function MarketDateNotice({
  date,
  today,
  reviewDay = today,
  latest,
  intraday,
  fixed,
  published,
  onReset,
}: {
  date: string;
  today: string;
  reviewDay?: string;
  latest: string;
  intraday: boolean;
  fixed: boolean;
  published: boolean;
  onReset: () => void;
}) {
  if (!date) return null;
  const closed = intraday && !!reviewDay && reviewDay < today;
  const automaticReplay = closed && !fixed && date === reviewDay;
  const historical = intraday
    ? !!today && date < today
    : (!!latest && date < latest) || (fixed && !!today && date < today);
  const unavailable = !intraday && !published;
  const latestFromPast =
    !intraday && published && date === latest && !!today && date < today;
  const title = unavailable
    ? "所选日期尚无已发布盘后行情"
    : automaticReplay
      ? "最近交易日回看"
      : historical
        ? "正在查看历史数据"
        : intraday
          ? date === today
            ? "正在查看今天"
            : "正在查看所选日期"
          : fixed
            ? "已固定观察日期"
            : latestFromPast
              ? "最新已发布行情（非今日）"
              : "最新已发布行情";
  const description = automaticReplay
    ? `今天（${today}）休市，已打开最近有留档的交易日。各时点仅展示当日记录。`
    : fixed
      ? `${latestFromPast ? `今天是 ${today}，当前仍为 ${date} 的历史收盘行情。` : ""}已固定当前观察日期。点击右侧按钮恢复默认浏览。`
      : intraday
        ? "交易日按当天查看，未采集时会提示缺档。休市时回看最近有留档的交易日。"
        : latestFromPast
          ? `今天是 ${today}，当前显示 ${date} 的历史收盘行情。盘中或休市时可查看最近发布日。盘后可到数据中心核对更新状态。`
          : "以已发布收盘行情为准。竞价、午评和盘中观察在休市时回看最近有留档的交易日。";
  return (
    <div
      className={`market-date-notice${historical || unavailable || latestFromPast ? " is-history" : ""}`}
      role="status"
      aria-label="当前盘面日期说明"
    >
      <CalendarDays size={18} aria-hidden="true" />
      <div className="market-date-notice-copy">
        <strong>
          {title}：<time dateTime={date}>{date}</time>
        </strong>
        <span>{description}</span>
      </div>
      {!automaticReplay && (fixed || historical || unavailable) && (
        <button className="btn" onClick={onReset} disabled={intraday && !today}>
          {intraday && !closed ? "回到今天" : "回到最新"}
        </button>
      )}
    </div>
  );
}
