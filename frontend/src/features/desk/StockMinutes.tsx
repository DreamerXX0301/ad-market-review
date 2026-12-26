import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { ChevronLeft, ChevronRight, Radio } from "lucide-react";
import { num } from "../../lib/format";
import { useChartPreferences } from "../../components/useChartPreferences";
import { MinuteReplay } from "./MinuteReplay";
import { LoadTape } from "./StockTapeTools";
import {
  completedMinutes,
  minuteCoverage,
  NATIVE_ONE,
  type MinuteDisplay,
} from "./stockTapeModel";
import type { StockTapeState } from "./useStockTape";
import { checkToday, useStockToday, type Today } from "./useStockToday";
import { useStudyHistory } from "./useStudyHistory";

import {
  AmountToggle,
  MinutePlot,
  TrendReadout,
  type PlotSettings,
} from "./MinutePlot";
import {
  chartSessions,
  minuteWindow,
  studyCoverage,
  quickRows,
} from "./minuteSeries";
const price = (n: number | null) => num(n);

function TodayTrend({
  symbol,
  anchor,
  snapshot,
  initial,
  close,
}: {
  symbol: string;
  anchor: string;
  snapshot: string;
  initial: Today;
  close: (reason?: string) => void;
}) {
  const { data, note, quote, stopped } = useStockToday(
    symbol,
    anchor,
    snapshot,
    close,
    initial,
  );
  const [focus, read] = useState<number | null>(null);
  const [settings, change] = useState<PlotSettings>({
    metric: "volume",
    kd: null,
    macd: false,
  });
  const rows = useMemo(
    () =>
      quote && data
        ? quickRows(
            data.trade_date,
            quote.points,
            "intraday",
            quote.through,
            data.minute,
          )
        : [],
    [quote, data],
  );
  const first = rows[0],
    last = rows.at(-1),
    point = rows[focus ?? -1] ?? last;
  return (
    <div className="stock-minutes today-trend" aria-label="当前个股盘中分时">
      <header className="minute-header">
        <strong>
          <Radio size={15} /> 今日分时
        </strong>
        <span>{data?.trade_date} · 北京时间</span>
        <button type="button" onClick={() => close()}>
          返回收盘回放
        </button>
        <AmountToggle settings={settings} change={change} />
      </header>
      {last && first && point && quote ? (
        <>
          <TrendReadout row={point} />
          <MinutePlot
            line
            multi={false}
            settings={settings}
            rows={rows}
            total={241}
            focus={focus}
            read={read}
          />
          <div className="minute-meta">
            <span>开盘基准 {price(first.close)}</span>
            <span>
              报价截至 <b>{quote.through}</b> · 采集{" "}
              {quote.fetched_at.slice(11, 19)}
            </span>
            <span>{quote.source} · 盘中暂存 · 未复权</span>
          </div>
          <div className="minute-replay today-update">
            <span
              role="status"
              className="tape-help"
              data-stopped={stopped || undefined}
            >
              {stopped && "已停止更新 · "}
              {note}
            </span>
            <span>仅前台更新，行情可能延迟，收盘后另行核验。</span>
          </div>
        </>
      ) : (
        <div className="minute-missing">
          <strong role="status">{note}</strong>
          <p>
            仅在本机核对交易日和前一日收盘行情后，才向公开来源请求这只股票。
          </p>
          <small>
            当前页面可见时每分钟更新，离开即停止。收盘数据可在回放中查看。
          </small>
          <button type="button" onClick={() => close()}>
            查看 {anchor} 收盘回放
          </button>
        </div>
      )}
    </div>
  );
}

export function StockMinutes({
  state,
  mode: display,
}: {
  state: StockTapeState;
  mode: MinuteDisplay;
}) {
  const { tape, day } = state;
  const mode = display === "five" ? "line" : display;
  const [longRange, setLongRange] = useState(20);
  const [fiveRange, setFiveRange] = useState(1);
  const span =
    display === "five"
      ? 5
      : mode === "line" || mode === 1
        ? 1
        : mode === 5
          ? fiveRange
          : longRange;
  const { preferences, update } = useChartPreferences();
  const settings = useMemo<PlotSettings>(
    () => ({
      metric: preferences.stockMinuteMetric,
      kd: preferences.stockMinuteKd,
      macd: preferences.stockMinuteMacd,
      boll: preferences.stockMinuteBoll,
    }),
    [preferences],
  );
  function change(value: PlotSettings) {
    update({
      stockMinuteMetric: value.metric,
      stockMinuteKd: value.kd,
      stockMinuteMacd: value.macd,
      stockMinuteBoll: !!value.boll,
    });
  }
  const chartSettings = useMemo(
    () =>
      mode === "line"
        ? { ...settings, kd: null, macd: false, boll: false }
        : settings,
    [mode, settings],
  );
  const longer = mode !== "line" && (mode >= 15 || (mode === 5 && span > 1));
  const readOnlyHistory =
    state.hosted || import.meta.env?.VITE_CORE_RESEARCH_REFERENCE === "1";
  const extra = useStudyHistory(
    tape,
    (longer || mode === 5) &&
      state.ready &&
      !state.busy &&
      !state.awaitingOpen &&
      !state.paused,
    longer && !readOnlyHistory,
  );
  const history = mode !== "line" && mode !== 1 ? extra.history : undefined;
  const map = useMemo(
    () => chartSessions(tape, mode, history),
    [tape, mode, history],
  );
  const [chosen, select] = useState<string | undefined>(state.minuteDate);
  const selected = chosen ?? day;
  const [cutoff, seek] = useState<string | null>(null);
  const [today, setToday] = useState<Today | null>(null);
  const [checking, check] = useState(false);
  const [notice, setNotice] = useState("");
  const closeToday = useCallback((reason?: string) => {
    setNotice(reason || "");
    check(false);
    setToday(null);
  }, []);
  const canWatch =
    display === "line" &&
    selected === day &&
    !cutoff &&
    tape?.latest &&
    !state.hosted;
  const masked = selected !== day || cutoff !== null || !!(today && canWatch);
  useEffect(() => {
    if (!canWatch) closeToday();
  }, [canWatch, closeToday]);
  useLayoutEffect(() => {
    state.mask(masked);
    return () => state.mask(false);
  }, [masked, state.mask]);
  const dates = Array.from(map.keys())
    .filter((d) => !history || tape?.minute_dates?.includes(d))
    .sort();
  const windowData = useMemo(
    () =>
      minuteWindow(
        tape,
        mode,
        selected || "",
        span,
        map,
        history,
        chartSettings.boll,
      ),
    [tape, mode, selected, span, map, history, chartSettings.boll],
  );
  const availableBars = completedMinutes(windowData.rows, cutoff);
  const { studied, bandCount, reason } = useMemo(
    () =>
      studyCoverage(
        windowData.rows,
        availableBars,
        !!chartSettings.boll,
        !!(chartSettings.kd || chartSettings.macd),
      ),
    [windowData, availableBars, chartSettings],
  );
  const temporary = windowData.dates.filter(
    (d) => map.get(d)?.expires_ms,
  ).length;
  const hasWindow =
    windowData.rows.length > 0 && windowData.dates.includes(selected || "");
  const actionDay = tape?.chips?.days?.at(-1);
  useEffect(() => {
    if (!canWatch || !checking || !day || !tape) return;
    const controller = new AbortController();
    const { signal } = controller;
    checkToday(state.id, day, signal)
      .then((result) => {
        if (signal.aborted) return;
        if (document.hidden) {
          closeToday();
          return;
        }
        if (
          result.version !== "stock-today-v1" ||
          result.instrument_id !== state.id ||
          result.snapshot_id !== tape.snapshot_id ||
          result.as_of !== day
        ) {
          closeToday("证券、日期或主行情已变化，请重新打开");
          return;
        }
        if (!result.can_request && !result.quote) {
          closeToday(result.reason || "当前无法查看盘中行情");
          return;
        }
        check(false);
        setToday(result);
      })
      .catch((e) => {
        if (!signal.aborted)
          closeToday(e instanceof Error ? e.message : "暂时无法核验交易时段");
      });
    return () => controller.abort();
  }, [checking, canWatch, state.id, day, tape, closeToday]);
  function setDay(date?: string) {
    select(date);
    setNotice("");
    if (cutoff && date) seek(date + cutoff.slice(10));
  }
  if (today && canWatch && day && tape)
    return (
      <TodayTrend
        key={state.id + "|" + tape.snapshot_id}
        symbol={state.id}
        anchor={day}
        snapshot={tape.snapshot_id}
        initial={today}
        close={closeToday}
      />
    );
  const at = selected ? dates.indexOf(selected) : -1;
  const session = selected ? map.get(selected) : null;
  const one = mode === "line" || mode === 1;
  const haveLine = tape?.intraday?.sessions?.some((s) => s.date === selected);
  const preparingMinute =
    selected === day &&
    (state.awaitingOpen ||
      (state.busy &&
        state.requestScope !== "notices" &&
        state.requestScope !== "chips"));
  const field =
    mode === "line" ? tape?.intraday : mode === 1 ? tape?.m1 : tape?.m5;
  const missing =
    mode === 1 && selected !== day
      ? haveLine
        ? "这一天留存了分时点，缺少逐分钟开盘价，无法绘制 1 分钟 K。"
        : "不能把 5 分钟柱拆成 1 分钟。"
      : field?.rejected?.find((r) => r.date === selected)?.reason ||
        field?.reason;
  return (
    <div className="stock-minutes" aria-label="个股分钟行情">
      <header className="minute-header">
        <strong>
          {display === "five"
            ? "5 日分时"
            : mode === "line"
              ? "分时走势"
              : mode + " 分钟 K"}
        </strong>
        {typeof mode === "number" && mode >= 5 && (
          <div
            className="minute-settings"
            role="group"
            aria-label="分钟 K 查看范围"
          >
            {[1, 5, 10, 20].map((n) => (
              <button
                type="button"
                key={n}
                onClick={() => (mode === 5 ? setFiveRange(n) : setLongRange(n))}
                aria-pressed={span === n}
                title={"截至所选日最近 " + n + " 个交易日"}
              >
                {n === 1 ? "单日" : n + " 日"}
              </button>
            ))}
          </div>
        )}
        {canWatch && (
          <button
            type="button"
            className="minute-today"
            title="本次查看时按分钟更新，离开或隐藏页面后停止"
            aria-busy={checking}
            disabled={checking}
            onClick={() => {
              setNotice("");
              check(true);
            }}
          >
            <Radio size={13} /> {checking ? "核对中…" : "今日分时"}
          </button>
        )}
        {canWatch && notice && (
          <span className="minute-notice" role="status">
            {notice}
            {session && " · 当前为 " + day + " 收盘回放"}
          </span>
        )}
        {mode !== 1 && dates.length > 0 && (
          <div className="minute-dates">
            <button
              type="button"
              disabled={at === 0}
              aria-label="前一留存日"
              onClick={() =>
                setDay(dates[at === -1 ? dates.length - 1 : at - 1])
              }
            >
              <ChevronLeft size={15} />
            </button>
            <select
              aria-label="分钟行情交易日"
              value={selected}
              onChange={(e) => setDay(e.target.value)}
            >
              {selected && !dates.includes(selected) && (
                <option value={selected}>{selected} 缺档</option>
              )}
              {day && selected !== day && !dates.includes(day) && (
                <option value={day}>{day} 缺档</option>
              )}
              {dates
                .slice()
                .reverse()
                .map((d) => (
                  <option key={d}>{d}</option>
                ))}
            </select>
            <button
              type="button"
              disabled={at < 0 || at >= dates.length - 1}
              aria-label="后一留存日"
              onClick={() => setDay(dates[at + 1])}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
        {hasWindow && (
          <>
            <span
              className="minute-window-note"
              title={
                windowData.missing.length
                  ? "以下交易日缺档，按已核验的交易日回看 " +
                    windowData.missing.join("、")
                  : "收盘留档 · 北京时间"
              }
            >
              {span === 1 && session
                ? minuteCoverage(session, mode)
                : windowData.dates.length -
                  windowData.missing.length +
                  "/" +
                  span +
                  " 日 · " +
                  windowData.rows.length +
                  (mode === "line" ? " 个分时点" : " 根")}
              {windowData.missing.length > 0 && (
                <b>
                  {" "}
                  · 缺{" "}
                  {mode === "line" && windowData.missing.length === 1
                    ? windowData.missing[0].slice(5)
                    : windowData.missing.length + " 日"}
                </b>
              )}
              {span === 1 && !temporary && " · 收盘留档"}
              {!!temporary && " · 含暂存 " + temporary + " 日"}
            </span>
            <AmountToggle settings={settings} change={change} />
            {mode !== "line" && (
              <div
                className="minute-settings"
                role="group"
                aria-label="分钟指标"
                title="BOLL 需要连续 20 根，KDJ 和 MACD 需要连续 35 根。缺档、除权或前收不符时重新累计。"
              >
                <button
                  type="button"
                  aria-pressed={!!settings.boll}
                  title="布林带副图 · 20 根收盘均价及上下 2 倍总体标准差"
                  onClick={() => change({ ...settings, boll: !settings.boll })}
                >
                  BOLL
                </button>
                <button
                  type="button"
                  title="KDJ · 与日 K 一致，只显示 K 和 D"
                  onClick={() =>
                    change({ ...settings, kd: settings.kd ? null : "KDJ" })
                  }
                  aria-pressed={!!settings.kd}
                >
                  KDJ
                </button>
                <button
                  type="button"
                  aria-pressed={settings.macd}
                  onClick={() => change({ ...settings, macd: !settings.macd })}
                >
                  MACD
                </button>
              </div>
            )}
            {!notice && !longer && mode !== 1 && (
              <span className="tape-help">
                北京时间 · 均价按当日累计额 ÷ 累计股数
              </span>
            )}
          </>
        )}
        {mode !== "line" && (
          <span
            className="minute-study-status"
            data-multi={mode !== 1 || undefined}
            role="status"
          >
            {mode === 1 &&
              hasWindow &&
              (settings.boll || settings.macd || settings.kd) && (
                <span title="仅用前一交易日已核验的高低收预热，不跨缺档或除权日。">
                  {!windowData.rows[0].reset
                    ? tape?.minute_dates?.at(-2)?.slice(5) +
                      (session?.format === NATIVE_ONE
                        ? " 1 分钟预热"
                        : " 分时预热")
                    : actionDay?.date === selected && actionDay?.action
                      ? "除权除息，当日重新预热"
                      : "前日资料不足或不可比，从当日预热"}
                </span>
              )}
            {settings.boll && hasWindow && (
              <span title="布林带独立累计 20 根连续可比收盘价">
                BOLL{" "}
                <span className="minute-study-count">
                  {bandCount}/{availableBars}
                </span>
                {mode === 1 && bandCount < availableBars && " · 部分待预热"}
              </span>
            )}
            {extra.note ||
              ((settings.kd || settings.macd) && hasWindow && (
                <span title="用窗口之前的真实分钟行情预热。缺档、除权或前收无法核验时，重新累计 35 根。">
                  {settings.boll || mode === 1
                    ? [settings.kd, settings.macd && "MACD"]
                        .filter(Boolean)
                        .join("、")
                    : "指标"}{" "}
                  <span className="minute-study-count">
                    {studied}/{availableBars}
                  </span>
                  {mode === 1 && studied < availableBars && " · 部分待预热"}
                </span>
              ))}
            {mode !== 1 &&
              hasWindow &&
              !extra.note &&
              (settings.boll || settings.macd || settings.kd) && (
                <span
                  className="minute-study-hint"
                  data-gap={!!reason || undefined}
                  title="K 线天数只统计图内行情。BOLL 需连续 20 根，KDJ 和 MACD 需连续 35 根。缺档或前收不可比时，从下一段重新累计。"
                >
                  {availableBars ? reason || "已用图前历史预热" : "等待首根"}
                  {readOnlyHistory && reason && " · 只读"}
                </span>
              )}
            {extra.submit && (
              <button
                type="button"
                onClick={extra.submit}
                title="仅补这只股票缺少的 5 分钟原价，包含最多 9 个预热日。资料最多暂存 15 天。"
              >
                补指标历史
              </button>
            )}
          </span>
        )}
      </header>
      {hasWindow ? (
        <MinuteReplay
          key={selected + "-" + display + "-" + span}
          windowData={windowData}
          settings={chartSettings}
          mode={mode}
          cutoff={cutoff}
          seek={seek}
        />
      ) : (
        <div className="minute-missing">
          <strong>
            {selected} · {mode === "line" ? "分时" : mode + " 分钟 K"}
          </strong>
          <p>
            {!state.ready || state.loading
              ? "正在读取本地分钟行情…"
              : preparingMinute
                ? "正在自动核对分钟行情，资料就绪后会直接显示。"
                : missing || "该交易日没有已核验的分钟档案"}
          </p>
          <small>
            {!state.ready || state.loading
              ? "先显示已核验的收盘资料。"
              : preparingMinute
                ? state.progress || "先检查本机留档，再补缺少的日期。"
                : mode === 1 && haveLine && !state.hosted
                  ? "分时走势仍可查看。分时点缺少完整的开高低价，不能当作 1 分钟 K。"
                  : one &&
                      !state.hosted &&
                      selected === day &&
                      /\.(SH|SZ)$/.test(state.id)
                    ? "补齐时会核对备用来源。5 分钟 K 不能拆成 1 分钟 K。"
                    : "公开来源的滚动历史有限，仅展示通过当日核验的资料。"}
          </small>
          {selected === day && state.minuteResult && !state.showRail && (
            <small role="status">{state.minuteResult}</small>
          )}
          {mode !== "line" && haveLine && (
            <button type="button" onClick={() => state.selectMinute("line")}>
              查看该日分时
            </button>
          )}
          {selected === day ? (
            state.ready &&
            !state.loading &&
            !preparingMinute && (
              <LoadTape
                state={state}
                scope="minutes"
                label={
                  tape?.opening?.enabled
                    ? "重新核对分钟行情"
                    : "补齐该股分钟行情"
                }
              />
            )
          ) : (
            <button type="button" onClick={() => setDay(day)}>
              返回观察日 {day}
            </button>
          )}
          {one && tape?.m5.sessions?.some((s) => s.date === selected) && (
            <button type="button" onClick={() => state.selectMinute(5)}>
              查看已留存的 5 分钟 K
            </button>
          )}
        </div>
      )}
    </div>
  );
}
