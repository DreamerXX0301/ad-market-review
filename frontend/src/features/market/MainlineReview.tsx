import DeskClose from "../desk/DeskClose";
import { closeLedger } from "../desk/mainlineEvidence";
import { inDesk } from "../desk/navigation";
import type { ThemeData } from "./ReviewThemes";
import { useState, useEffect } from "react";
import {
  ChevronDown,
  CircleHelp,
  RefreshCw,
  ScanEye,
  GitBranch,
  ListChecks,
  Repeat2,
  BookOpenCheck,
  Sparkles,
  History,
} from "lucide-react";
import { useApi, usePageActive } from "../../lib/api";
import ReviewFocus, {
  type Position,
  type ReviewFocusData,
} from "./ReviewFocus";
import ReviewLedger, { type ReviewLedgerData } from "./ReviewLedger";
import ReviewRotation, { type ReviewRotationData } from "./ReviewRotation";
import ReviewLearning, { type ReviewLearningData } from "./ReviewLearning";
import ReviewForecast, { type ReviewForecastData } from "./ReviewForecast";
import type { ReviewHeightData } from "./ReviewHeight";
import type { CloseStocks } from "./ReviewStock";
import ReviewTabs from "./ReviewTabs";
import { readCloseReturn, useReviewChapter } from "./reviewNavigation";
import ReviewThemes, { boundThemes } from "./ReviewThemes";
import ThemeSummary from "./ThemeSummary";
import "./MainlineReview.css";

type ClosePoint = {
  date: string;
  slot: "close";
  snapshot_id: string;
  observed_at: string;
  available_at: string;
};
type Scope = {
  date: string;
  snapshotId: string;
  archive?: React.ReactNode;
  refresh?: number;
  isToday?: boolean;
  onStock?: (code: string, point: ClosePoint) => void;
  topicLink?: (row: Position, at: ClosePoint) => React.ReactNode;
};
type Unverified = { state: "unknown"; unverified: true; reason: string };
export type Review = {
  version: "mainline-review-v1";
  date: string;
  slot: "close";
  snapshot_id: string;
  reason: string | null;
  point?: ClosePoint;
  state: "available" | "partial" | "empty" | "unknown" | "pending";
  topics_scanned?: number | null;
  topics_comparable?: number | null;
  replay?: boolean;
  close_stocks?: CloseStocks;
  height?: ReviewHeightData;
  themes?: ThemeData;
  focus?: ReviewFocusData | Unverified;
  ledger?: ReviewLedgerData | Unverified;
  rotation?: ReviewRotationData | Unverified;
  learning?: ReviewLearningData | Unverified;
  forecast?: ReviewForecastData | Unverified;
};

const chapters = {
  focus: { name: "主观察与挑战者", icon: ScanEye },
  themes: { name: "题材与分支", icon: GitBranch },
  ledger: { name: "昨日判断复核", icon: ListChecks },
  rotation: { name: "补涨、补跌与轮动", icon: Repeat2 },
  learning: { name: "错例与规则对照", icon: BookOpenCheck },
  forecast: { name: "AI 判断复核", icon: Sparkles },
};
type Chapter = keyof typeof chapters;

function panel<T extends object>(
  data: T | Unverified | undefined,
  render: (value: T) => React.ReactNode,
) {
  if (!data || "unverified" in data)
    return (
      <div className="review-panel-empty" role="status">
        <CircleHelp size={18} aria-hidden />
        {data?.reason || "本项证据待核。"}
      </div>
    );
  return render(data);
}

export function ReviewContent({
  data,
  date,
  snapshotId,
  topicLink,
  onStock,
  archive,
  reload,
  loading,
}: Scope & { data: Review; reload?: () => void; loading?: boolean }) {
  const [chapter, setChapter, theme] = useReviewChapter<Chapter>(date, "close");
  const { point } = data;
  const mismatch =
    data.version !== "mainline-review-v1" ||
    data.date !== date ||
    data.slot !== "close" ||
    data.snapshot_id !== snapshotId ||
    (point &&
      (point.date !== date ||
        point.slot !== "close" ||
        point.snapshot_id !== snapshotId));
  if (mismatch || !point) {
    return (
      <div className="cycle-review-toolbar">
        <p role={mismatch ? "alert" : "status"}>
          {mismatch
            ? "收盘来源已变化，请重新读取。"
            : data.reason || "尚无所选收盘证据。"}
        </p>
        {reload && (
          <button type="button" onClick={reload} disabled={loading}>
            重新读取
          </button>
        )}
        {archive}
      </div>
    );
  }
  const ledger = closeLedger(data);
  const stocks = {
    quotes: data.close_stocks,
    onStock: onStock && ((code: string) => onStock(code, point)),
  };
  return (
    <>
      <ReviewTabs
        tabs={chapters}
        value={chapter}
        change={setChapter}
        label="主线复盘章节"
        archive={archive}
      />
      <section aria-label={chapters[chapter].name}>
        {chapter === "focus" && (
          <ThemeSummary
            data={data.themes}
            point={point}
            open={() => setChapter("themes")}
          />
        )}
        {chapter === "themes" &&
          (boundThemes(data.themes, point) ? (
            <ReviewThemes
              data={data.themes}
              point={point}
              initialTheme={theme}
              onStock={stocks.onStock}
            />
          ) : (
            <p className="review-panel-empty" role="status">
              本档缺少匹配的题材证据。
            </p>
          ))}
        {chapter === "focus" &&
          panel(data.focus, (value) => (
            <ReviewFocus
              topicLink={topicLink && ((row) => topicLink(row, point))}
              height={data.height}
              data={value}
              point={point}
              ledger={ledger}
              {...stocks}
            />
          ))}
        {chapter === "ledger" &&
          panel(data.ledger, () =>
            ledger ? (
              <ReviewLedger data={ledger} {...stocks} />
            ) : (
              <p className="review-panel-empty">
                昨日判断与所选收盘时点不一致。
              </p>
            ),
          )}
        {chapter === "rotation" &&
          panel(data.rotation, (value) => (
            <ReviewRotation data={value} {...stocks} />
          ))}
        {chapter === "learning" &&
          panel(data.learning, (value) =>
            value.as_of === date ? (
              <ReviewLearning data={value} />
            ) : (
              <p className="review-panel-empty">规则样本与所选日期不一致。</p>
            ),
          )}
        {chapter === "forecast" && (
          <ReviewForecast data={data.forecast} date={date} />
        )}
      </section>
      <div className="cycle-review-source">
        <span>
          {!archive && date + " · 正式收盘 · "}
          {point.available_at.slice(11, 19)} 可知
        </span>
        <span className="cycle-review-replay">
          <History size={14} aria-hidden />
          {data.replay ? "原档为事后回放" : "原档当日留存"}
          {ledger?.today?.replay && " · 今日规则为事后回放"}
        </span>
        <span>
          本档扫描 {data.topics_scanned ?? "待核"} 个方向，可比{" "}
          {data.topics_comparable ?? "待核"} 个。空榜仅限本档覆盖范围。
        </span>
        {reload && (
          <button type="button" onClick={reload} disabled={loading}>
            <RefreshCw size={13} aria-hidden /> 重新读取
          </button>
        )}
      </div>
    </>
  );
}

function ReadReview(scope: Scope) {
  const params = new URLSearchParams({
    date: scope.date,
    snapshot_id: scope.snapshotId,
    slot: "close",
  });
  const active = usePageActive();
  const { data, error, loading, reload } = useApi<Review>(
    "/market/intraday/mainline/review?" + params,
    [scope.refresh],
  );
  useEffect(() => {
    if (
      !active ||
      !scope.isToday ||
      loading ||
      error ||
      (data?.state !== "pending" && data?.state !== "empty")
    )
      return;
    const timer = window.setTimeout(reload, 30000);
    return () => window.clearTimeout(timer);
  }, [active, scope.isToday, loading, error, data?.state, reload]);
  return (
    <div className="cycle-review-body">
      {!error && data ? (
        inDesk() ? (
          <DeskClose
            linked
            initialChapter={active ? readCloseReturn(scope.date) : undefined}
            data={data}
            date={scope.date}
            snapshotId={scope.snapshotId}
            archive={scope.archive}
            onStock={
              scope.onStock && data.point
                ? (code) => scope.onStock?.(code, data.point!)
                : undefined
            }
            reload={reload}
            loading={loading}
          />
        ) : (
          <ReviewContent
            {...scope}
            data={data}
            reload={reload}
            loading={loading}
          />
        )
      ) : (
        <div className="cycle-review-toolbar">
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p role="status">正在核对收盘留档和题材记录…</p>
          )}
          {scope.archive}
        </div>
      )}
      {error && (
        <button type="button" onClick={reload} disabled={loading}>
          重新读取
        </button>
      )}
    </div>
  );
}

function Disclosure(scope: Scope) {
  const active = usePageActive();
  const [open, setOpen] = useState(() => !!readCloseReturn(scope.date));
  useEffect(() => {
    if (active && readCloseReturn(scope.date)) setOpen(true);
  }, [active, scope.date]);
  return (
    <div className="cycle-review">
      <button
        className="cycle-review-trigger"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <strong>主线复盘</strong>
        <span>看主线是否延续、谁在接力、昨日判断哪里出错</span>
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && <ReadReview {...scope} />}
    </div>
  );
}

export default function MainlineReview(scope: Scope) {
  if (!scope.date || !scope.snapshotId) return null;
  const View = scope.archive ? ReadReview : Disclosure;
  return <View key={scope.date + "/" + scope.snapshotId} {...scope} />;
}
