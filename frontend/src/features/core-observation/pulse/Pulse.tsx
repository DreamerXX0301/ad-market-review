import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Activity, ChevronRight, RefreshCw, Radio, Search } from "lucide-react";
import { lazyView } from "../../../components/LazyView";
import { useApi, usePageActive } from "../../../lib/api";
import { useWorkspacePageVisible } from "../../../components/workspacePageVisibility";
import {
  defaultDisplay,
  cash,
  count,
  fmt,
  labels,
  match,
  md,
  pulsePath,
  research,
  time,
  usePulse,
} from "./model";
import type { Clock, Desk, Market, Overview, Panel, Place } from "./model";
import type { BoardSelection } from "./rotationBoardModel";
import { Dialog, Drop, Find, Note, P, Paging, Seg, Tag } from "./Ui";
import Main from "./Main";
import { RosterHost } from "./Hub";
import "./desk.css";
import "./cycle.css";
import "./workspace.css";
import {
  coreLink,
  corePage,
  followPanel,
  marketTool,
  point,
  topicKey,
  toolOf,
  hashParts,
} from "./routes";
import {
  ArrowLeft,
  BookOpen,
  History,
  UsersRound,
  Repeat2,
} from "lucide-react";

const Hand = lazyView(() => import("./Hand"));
const Rotation = lazyView(() => import("./Rotation"));
const RotationBoard = lazyView(() => import("./RotationBoard"));
const Replay = lazyView(() => import("./Replay"));
const Cases = lazyView(() => import("./Cases"));
const Crowd = lazyView(() => import("./Crowd"));
const Compare = lazyView(() => import("./Compare"));
const StockPanel = lazyView(() => import("./StockPanel"));
type Props = {
  page: Panel;
  market?: boolean;
  sharedClock?: ReturnType<typeof useApi<Clock>>;
  date: string;
  fixedDate: boolean;
  onDate: (d: string | null) => void;
};
function params() {
  return new URLSearchParams(location.hash.split("?")[1]);
}
function requestedSlot() {
  return point(params());
}
function requestedTopic() {
  return topicKey(params());
}
function requestedDisplay() {
  const q = params();
  if (marketTool(location.hash)) {
    const scope = q.get("scope") || "concept",
      index = q.get("index") || "0",
      metric = q.get("metric") || "gain",
      period = q.get("period") || "1";
    return {
      ...defaultDisplay,
      scope: ["concept", "industry", "branch", "parent"].includes(scope)
        ? scope
        : "concept",
      benchmark: /^[0-3]$/.test(index) ? index : "0",
      metric: ["gain", "limits", "warm", "share", "flow"].includes(metric)
        ? metric
        : "gain",
      period: ["1", "3", "5", "10", "20"].includes(period) ? period : "1",
      contrast: q.get("contrast") !== "0" && !!requestedTopic(),
    };
  }
  const study = q.get("study");
  if (
    research &&
    params().get("pulse") === "cases" &&
    (study === "medicine" || study === "annual")
  )
    return { ...defaultDisplay, archive: study };
  return params().get("pulse") === "crowd" &&
    study &&
    (study === "intraday" ||
      study === "daily" ||
      (research && ["pre", "years"].includes(study)))
    ? { ...defaultDisplay, study, crowd: "verify" as const }
    : defaultDisplay;
}
export default function Pulse({
  date,
  fixedDate,
  page,
  onDate,
  market = false,
  sharedClock,
}: Props) {
  const visiblePage = useWorkspacePageVisible();
  const active = usePageActive(),
    [slot, setSlot] = useState(requestedSlot),
    [code, setTopic] = useState(requestedTopic);
  const rosterHost = useContext(RosterHost);
  const [display, updateDisplay] = useState(requestedDisplay);
  // Bundle the comparison named on entry. Toggling it in place must not
  // refetch the overview or unmount the player.
  const [entryComparison, setEntryComparison] = useState(() =>
    display.contrast ? code : "",
  );
  // A retained view can wake on a new hash before its parent has applied that navigation.
  // Never write a previous page's topic or time over an unconsumed link.
  const [address, accept] = useState(() => location.hash);
  const [version, refresh] = useState(0),
    [find, setFind] = useState(false);
  const [board, openBoard] = useState<BoardSelection | null>(null);
  const [table, inspect] = useState<{
    code: string;
    tab?: "all" | "limits" | "trend";
  } | null>(null);
  const [profile, show] = useState<{
    id: string;
    other?: string;
    intraday?: boolean;
  } | null>(null);
  const localClock = useApi<Clock>(
    sharedClock ? null : pulsePath("clock", { date: date || undefined }),
  );
  const clock = sharedClock ?? localClock;
  const c = clock.data;
  const live = slot === "latest";
  const day = c?.date || date;
  // Resolve the receipt once. A publication between clock and overview
  // must not silently select a newer snapshot than the one displayed.
  const previous = useRef<{ overview: Overview; revision: string } | null>(
    null,
  );
  const selection: Place = {
    date: day,
    slot: live ? c?.latest || "close" : slot,
    revision: (c?.revision || "") + "-" + version,
  };
  const request = usePulse<Overview>(
    "overview",
    selection,
    {
      with_topic:
        page === "main" && selection.slot === "close" ? true : undefined,
      with_rotation: page === "rotation" ? true : undefined,
      with_replay: page === "replay" ? true : undefined,
      replay_code: page === "replay" ? entryComparison || undefined : undefined,
    },
    !!c,
  );
  const verified =
    request.data?.date === day &&
    request.data?.slot === selection.slot &&
    !request.error
      ? request.data
      : null;
  // Retain only the previous visible live receipt while the next one is in
  // flight. Never transfer results into a pinned time, a gap or another day.
  const prior = previous.current;
  const advancing =
    live &&
    day === c?.today &&
    !verified &&
    !clock.error &&
    !request.error &&
    prior?.overview.date === day &&
    c.slots.some((s) => s.received && s.slot === prior.overview.slot) &&
    c.slots.findIndex((s) => s.slot === prior.overview.slot) <
      c.slots.findIndex((s) => s.slot === selection.slot);
  const data = verified ?? (advancing ? prior.overview : null);
  const at = data?.slot || selection.slot;
  const place = {
    ...selection,
    slot: at,
    revision: advancing ? prior.revision : selection.revision,
  };
  useLayoutEffect(() => {
    if (
      !live ||
      request.error ||
      clock.error ||
      day !== c?.today ||
      (verified && !verified.known)
    )
      previous.current = null;
    else if (verified)
      previous.current = { overview: verified, revision: selection.revision };
  }, [
    live,
    day,
    c?.today,
    verified,
    request.error,
    clock.error,
    selection.revision,
  ]);
  const names = useMemo(
    () => new Map(data?.signals.map((s) => [s.code, s])),
    [data],
  );
  const focus =
    names.get(code) ||
    data?.active[0] ||
    data?.watch[0] ||
    data?.signals.find((s) => s.scope === "concept" && s.p != null) ||
    null;
  useLayoutEffect(() => {
    if (!active) return;
    function read() {
      if (
        market
          ? !!marketTool(location.hash)
          : location.hash.startsWith("#core-observation") &&
            (page === "hand" || params().has("pulse"))
      ) {
        accept(location.hash);
        setSlot(requestedSlot());
        const topic = requestedTopic();
        const next = requestedDisplay();
        setTopic(topic);
        updateDisplay(next);
        setEntryComparison(next.contrast ? topic : "");
        openBoard(null);
        show(null);
        inspect(null);
        setFind(false);
      }
    }
    if (location.hash !== address) read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [market, active, address, page, date, fixedDate]);
  useEffect(() => {
    if (!active || location.hash !== address) return;
    function remember(next: string) {
      if (location.hash === next) return;
      history.replaceState(history.state, "", next);
      accept(next);
    }
    if (market) {
      if (marketTool(location.hash) !== page) return;
      const { q, route } = hashParts(location.hash);
      if (!live) q.set("slot", slot);
      else q.delete("slot");
      if (code) q.set("topic", code);
      else q.delete("topic");
      if (page === "rotation") {
        q.set("scope", display.scope);
        q.set("metric", display.metric);
        q.set("period", display.period);
      } else {
        q.set("index", display.benchmark);
        q.set("contrast", display.contrast ? "1" : "0");
      }
      remember("#" + route + "?" + q);
      window.dispatchEvent(
        new CustomEvent("market-tool-position", {
          detail: { date: day, slot: c ? at : undefined },
        }),
      );
      return;
    }
    const roster = page === "hand" && corePage(location.hash) === "manual";
    if (
      hashParts(location.hash).route !== "core-observation" ||
      (!roster && corePage(location.hash) !== page)
    )
      return;
    const q = new URLSearchParams(roster ? undefined : { pulse: page });
    if (fixedDate) q.set("date", date);
    if (page === "crowd" && display.crowd === "verify")
      q.set("study", display.study);
    if (research && page === "cases" && display.archive)
      q.set("study", display.archive);
    if (!live) q.set("slot", slot);
    if (code) q.set("topic", code);
    remember("#core-observation" + (q.size ? "?" + q : ""));
  }, [
    address,
    date,
    fixedDate,
    page,
    slot,
    code,
    active,
    display.crowd,
    display.study,
    display.archive,
    market,
    display.scope,
    display.metric,
    display.period,
    display.benchmark,
    display.contrast,
    day,
    c?.latest,
  ]);
  const resumeClock = useRef(false);
  useEffect(() => {
    // Leaving the workspace closes its dialogs. Hiding a browser tab only
    // suspends reads and cancels foreground subscriptions.
    if (!visiblePage) {
      openBoard(null);
      resumeClock.current = false;
      show(null);
      inspect(null);
      setFind(false);
      return;
    }
    if (!active) {
      resumeClock.current = document.hidden;
      return;
    }
    const resumed = resumeClock.current;
    resumeClock.current = false;
    if (!c || !live || (fixedDate && date < c.today)) return;
    const check = () => {
      if (document.visibilityState === "visible") clock.reload();
    };
    if (resumed) check();
    const run = window.setInterval(check, 30000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(run);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active, visiblePage, live, c?.today, fixedDate, date, clock.reload]);
  function go(d: string | null, s = slot) {
    openBoard(null);
    setSlot(s);
    setFind(false);
    show(null);
    inspect(null);
    onDate(d);
  }
  function jump(tab: Panel, key?: string, d?: string, s?: string) {
    openBoard(null);
    if (toolOf(tab) || market) {
      const target = key ?? focus?.code ?? "";
      const targetSlot = s || (d && d !== day ? "close" : slot);
      setFind(false);
      inspect(null);
      show(null);
      location.hash = followPanel(
        tab,
        page,
        d || day,
        target,
        targetSlot,
        names.get(target)?.scope,
      );
      return;
    }
    if (tab !== page) {
      location.hash = coreLink(
        tab,
        d || (fixedDate ? day : undefined),
        key ?? code,
        s || (d && d !== day ? "close" : slot),
      );
      return;
    }
    if (d) go(d, s || (d === day ? slot : "close"));
    if (key !== undefined) setTopic(key);
    setFind(false);
    inspect(null);
    show(null);
  }
  const ctx: Desk | null =
    c && data
      ? {
          ...place,
          overview: data,
          topic: focus,
          pinned: !!code && focus?.code === code,
          clock: c,
          name: (k) => names.get(k)?.name || k,
          display,
          changeDisplay: (key, val) =>
            updateDisplay((old) => ({ ...old, [key]: val })),
          jump,
          setTopic,
          following: live && day === c.today && at !== "close",
          openStock: (id, other, intraday) => show({ id, other, intraday }),
          inspect: (key, tab) => inspect({ code: key, tab }),
        }
      : null;
  if (!c && page !== "hand")
    return (
      <Note error={clock.error} reload={clock.reload}>
        读取本地发布记录…
      </Note>
    );
  const track = live && c && (day === c.today || (!fixedDate && day < c.today));
  const missing = c
    ? c.slots.filter(
        (t) =>
          !t.received &&
          c.slots.indexOf(t) < c.slots.findIndex((t) => t.slot === at),
      )
    : [];
  const controls = c && (
    <div className="cp-inline">
      <Drop
        value={slot}
        label="行情时点"
        onChange={(v) => setSlot(v)}
        options={[
          ["latest", "跟随最新"],
          ...c.slots.map(
            (t) => [t.slot, t.label + (t.received ? "" : " · 未留档")] as const,
          ),
        ]}
      />
      <button
        className="cp-link"
        onClick={() => {
          setTopic("");
          go(null, "latest");
        }}
      >
        最新
      </button>
      <button
        className="cp-icon"
        title="重新核验"
        onClick={() => {
          clock.reload();
          rosterHost?.reload();
          refresh((n) => n + 1);
        }}
      >
        <RefreshCw className={clock.loading ? "cp-busy" : ""} size={15} />
      </button>
      <small className="cp-clock-caption">
        {data?.available ? (
          <>
            {track && <Radio size={14} />}{" "}
            {c.slots.find((t) => t.slot === at)?.label} · {time(data.available)}{" "}
            发布{advancing ? " · 正在核对新档" : track ? " · 自动检查" : ""}
          </>
        ) : (
          ""
        )}
      </small>
    </div>
  );
  return (
    <section className="cp" aria-label="主线与盘面">
      {page !== "hand" && c && (
        <div className="cp-row cp-clock">
          {controls}
          <div className="cp-inline cp-subtools">
            {!market && page !== "main" && (
              <button className="cp-btn" onClick={() => jump("main", code)}>
                <ArrowLeft size={15} />
                返回主线
              </button>
            )}
            {!market && (
              <button
                className="cp-btn"
                onClick={() => jump("rotation", focus?.code)}
              >
                <Repeat2 size={15} />
                热点轮动
              </button>
            )}
            {!market && page !== "crowd" && (
              <button className="cp-btn" onClick={() => jump("crowd", code)}>
                <UsersRound size={15} />
                弱市抱团
              </button>
            )}
            {!market && page !== "cases" && (
              <button
                className="cp-btn"
                onClick={() => jump("cases", focus?.code)}
              >
                <History size={15} />
                历史推演
              </button>
            )}
            {research && page === "cases" && (
              <a
                href="/__research/original.html"
                className="cp-link"
                target="_blank"
                rel="noopener noreferrer"
              >
                <BookOpen size={15} />
                调研原版
              </a>
            )}
            <button
              className="cp-btn"
              onClick={() => setFind(true)}
              disabled={!data?.signals.length}
            >
              <Search size={15} />
              全部热点
            </button>
          </div>
        </div>
      )}
      {clock.error && <Note error={clock.error} reload={clock.reload} />}
      {page === "hand" && (
        <Hand ctx={ctx} slot={live ? "latest" : slot} clock={controls} />
      )}
      {!ctx || !data ? (
        !clock.error && (
          <Note error={request.error} reload={request.reload}>
            核验所选时点的名单、报价和历史记录…
          </Note>
        )
      ) : (
        <>
          {data.market && page !== "replay" && page !== "hand" && (
            <MarketLine
              m={data.market}
              click={() => jump("replay", focus?.code)}
            />
          )}
          {data.issue && (
            <div className="cp-alert">
              <strong>{data.known ? "暂停判断" : "暂无数据"}</strong>{" "}
              {data.issue}。不沿用上一档结论。
              {c?.latest && at !== c.latest && (
                <button className="cp-link" onClick={() => setSlot("latest")}>
                  回到最近留档
                </button>
              )}
            </div>
          )}
          {page === "hand" ? null : data.known ||
            page === "replay" ||
            page === "crowd" ? (
            <>
              {page === "main" ? (
                <Main
                  key={day + (at === "close" ? "day" : "intraday")}
                  ctx={ctx}
                  all={() => setFind(true)}
                />
              ) : page === "rotation" ? (
                <Rotation ctx={ctx} openBoard={openBoard} />
              ) : page === "replay" ? (
                <Replay ctx={ctx} openBoard={openBoard} />
              ) : page === "cases" ? (
                <Cases key={day + at} ctx={ctx} />
              ) : (
                <Crowd ctx={ctx} />
              )}
            </>
          ) : (
            <Note>
              当前日期或档位没有可核验的数据。可在上方选择历史日期或已发布时点。
            </Note>
          )}
          <div className="cp-foot">
            <span>
              扶摇留存行情 · 交易日 {day} · {live ? "最新发布" : "指定时点"} ·
              未复权
            </span>
            {missing.length > 0 && (
              <span>未留档 {missing.map((t) => t.label).join("、")}</span>
            )}
            <details>
              <summary>数据核验</summary>
              <p>
                观测 {data.observed || "未核验"}　可见{" "}
                {data.available || "未核验"}　来源 {data.source || "未核验"}
              </p>
              <p>
                仅在当前页检查已发布的本地档位。盘中独立判断，午休后重算连续性。成交占比不代表净流入。所有状态仅供历史研究。
              </p>
              {Object.entries(data.gaps).map(([k, v]) => (
                <p key={k}>
                  {k}　{v}
                </p>
              ))}
            </details>
          </div>
          {find && (
            <TopicPicker
              ctx={ctx}
              close={() => setFind(false)}
              openBoard={page === "rotation" ? openBoard : undefined}
            />
          )}
          {board && (page === "rotation" || page === "replay") && (
            <RotationBoard
              ctx={ctx}
              selected={board}
              close={() => openBoard(null)}
            />
          )}
          {table && (
            <Compare
              ctx={ctx}
              code={table.code}
              initial={table.tab}
              close={() => inspect(null)}
            />
          )}
          {profile && (
            <StockPanel
              ctx={ctx}
              topic={
                table?.code ||
                (page === "hand" && !ctx.pinned ? undefined : ctx.topic?.code)
              }
              id={profile.id}
              other={profile.other}
              intraday={profile.intraday}
              close={() => show(null)}
            />
          )}
        </>
      )}
    </section>
  );
}
function MarketLine({ m, click }: { m: Market; click: () => void }) {
  const index = m.indices[0];
  return (
    <button className="cp-market" onClick={click} title="大盘回顾">
      <b>
        <Activity size={17} />
        {m.label}
      </b>
      <span>
        上证 <b>{fmt(index.close)}</b> <P v={index.p} />
      </span>
      <span>
        涨跌 <b className="cp-up">{count(m.up)}</b> /{" "}
        <b className="cp-down">{count(m.down)}</b>
      </span>
      <span>
        涨停 <b className="cp-up">{count(m.limits)}</b> 跌停{" "}
        <b className="cp-down">{count(m.falls)}</b>
      </span>
      <span>
        成交 <b>{cash(m.amount)}</b>
      </span>
      <span className="cp-replay-link">
        大盘回顾 <ChevronRight size={15} />
      </span>
    </button>
  );
}
function TopicPicker({
  ctx,
  close,
  openBoard,
}: {
  ctx: Desk;
  close: () => void;
  openBoard?: (selection: BoardSelection) => void;
}) {
  const [filter, set] = useState("popular"),
    [q, find] = useState(""),
    [page, move] = useState(0);
  const rows = ctx.overview.signals.filter(
    (s) =>
      match(q, s.name, s.code) &&
      (!q.trim()
        ? filter === "popular"
          ? ["industry", "concept"].includes(s.scope)
          : filter === "full"
            ? s.full && s.team
            : filter === "confirmed"
              ? s.phase === "核心"
              : s.scope === filter
        : true),
  );
  const size = 22;
  return (
    <Dialog
      title="全部热点"
      sub={md(ctx.date) + " · " + count(rows.length) + " 个方向"}
      onClose={close}
      large
    >
      <div className="cp-row cp-tools">
        <Seg
          label="题材范围"
          options={[
            ["popular", "热点"],
            ["full", "集体走强"],
            ["confirmed", "核心阶段"],
            ["industry", "行业"],
            ["concept", "概念"],
            ["branch", "细分行业"],
            ["parent", "上位主题"],
            ["attribute", "过滤项"],
          ]}
          value={filter}
          onChange={(k) => {
            set(k);
            move(0);
            find("");
          }}
        />
        <Find
          label="跨分类搜题材或代码"
          auto
          value={q}
          onChange={(v) => {
            find(v);
            move(0);
          }}
        />
      </div>
      <div className="cp-scroll">
        <table className="cp-table">
          <thead>
            <tr>
              <th>方向</th>
              <th>范围</th>
              <th>阶段</th>
              <th>涨跌幅</th>
              <th>上涨 / 可比</th>
              <th>涨停</th>
              <th>接力</th>
              <th>跟踪池</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(page * size, (page + 1) * size).map((s) => (
              <tr
                key={s.code}
                onClick={() => {
                  if (!openBoard) return ctx.jump("main", s.code);
                  close();
                  openBoard({
                    date: ctx.date,
                    slot: ctx.slot,
                    code: s.code,
                    name: s.name,
                  });
                }}
                className="cp-hit"
              >
                <td>
                  <button className="cp-name">{s.name}</button>
                </td>
                <td>{labels[s.scope]}</td>
                <td>
                  <Tag>{s.filter || s.stage}</Tag>
                </td>
                <td>
                  <P v={s.p} />
                </td>
                <td>
                  {count(s.u)} / {count(s.n)}
                </td>
                <td>{count(s.h)}</td>
                <td>{count(s.relay)}</td>
                <td>{s.phase || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <Note>当前范围没有匹配项</Note>}
      <Paging page={page} total={rows.length} limit={size} set={move} />
      <small>全局搜索可查看单列项，交易属性和上位主题不占主线席位。</small>
    </Dialog>
  );
}
