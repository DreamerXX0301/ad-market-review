import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
} from "react";
import { CheckCircle2, X } from "lucide-react";
import { lazyView } from "../../components/LazyView";
import { useApi, usePageActive } from "../../lib/api";
import type ManualCoreObservation from "./ManualCoreObservation";
import type { ManualPool } from "./coreManualApi";
import { pulsePath, research, type Clock, type Page } from "./pulse/model";
import {
  coreLink,
  corePage,
  hashParts,
  legacyTool,
  point,
  topicKey,
  toolOf,
} from "./pulse/routes";
import { Hub, type Bundle } from "./pulse/Hub";
import "./pulse/desk.css";
import "./pulse/workspace.css";

const Manual = lazyView(() => import("./ManualCoreObservation"));
const Pulse = lazyView(() => import("./pulse/Pulse"));
const Collect = lazyView(() => import("./pulse/Collect"));

function source() {
  const { q } = hashParts(location.hash);
  return { code: topicKey(q), slot: point(q) };
}
export default function CoreWorkbench(
  props: ComponentProps<typeof ManualCoreObservation>,
) {
  const active = usePageActive();
  const [page, setPage] = useState<Page>(() => corePage(location.hash));
  const [previous, remember] = useState(source);
  const [target, request] = useState<{ id?: string } | null>(null);
  const [collect, pick] = useState<Bundle | null>(null);
  const [notice, report] = useState("");
  const [handGroup, setHandGroup] = useState("all");
  const [listSlot, setListSlot] = useState(() => source().slot);
  const [spot, locate] = useState<{
    day: string;
    code: string;
    id: string;
  } | null>(null);
  const pool = props.poolRead.error ? null : props.poolRead.data || null;
  const current = useMemo(
    () => new Map(pool?.items.map((m) => [m.instrument_id, m])),
    [pool],
  );
  const machine = page !== "manual" && page !== "hand" && !toolOf(page);
  // A new intraday publication may precede the first hand-pool sample of the day.
  const clock = useApi<Clock>(!props.fixedDate ? pulsePath("clock", {}) : null);
  const latest = clock.data?.date;
  const day =
    !props.fixedDate && latest && latest > props.date ? latest : props.date;
  // The list and the analysis pages share Pulse's clock. Manual samples have an independent cadence.
  useLayoutEffect(() => {
    function enter() {
      if (hashParts(location.hash).route !== "core-observation") {
        pick(null);
        locate(null);
        return;
      }
      if (corePage(location.hash) !== "main") locate(null);
      const moved = legacyTool(location.hash);
      if (moved) {
        location.replace(moved);
        return;
      }
      const next = corePage(location.hash);
      setPage(next);
      setListSlot(source().slot);
      if (next === "hand") request((t) => t ?? {});
      remember(source());
      pick(null);
    }
    enter();
    window.addEventListener("hashchange", enter);
    return () => window.removeEventListener("hashchange", enter);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => report(""), 6000);
    return () => clearTimeout(t);
  }, [notice]);
  function manual(name?: "members", id?: string) {
    const from = source();
    if (machine) remember(from);
    if (name) request({ id });
    const to = coreLink(
      "manual",
      props.fixedDate ? day : undefined,
      from.code,
      from.slot,
    );
    locate(null);
    if (active && location.hash !== to) location.hash = to;
    setPage("manual");
  }
  function visit(next: "main", key?: string, slot?: string) {
    // A pinned slot is written with history.replaceState, which doesn't fire hashchange.
    const origin = active ? source() : previous;
    const at = slot ?? origin.slot;
    const code = key ?? origin.code;
    const to = coreLink(next, props.fixedDate ? day : undefined, code, at);
    request(null);
    if (active && location.hash !== to) location.hash = to;
    else setPage(next);
  }
  const main = (key?: string, slot?: string, id?: string) => {
    locate(id && key ? { day, code: key, id } : null);
    visit("main", key, slot);
  };
  const hand = () => manual("members");
  function save(next: ManualPool, text: string) {
    props.poolRead.setData({
      ...next,
      today: next.today || props.today,
      default_date: next.default_date ?? pool?.default_date,
    });
    const destination = next.groups.find(
      (g) => !pool?.groups.some((prev) => prev.id === g.id),
    );
    if (destination) setHandGroup(destination.id);
    else if (collect) setHandGroup("all");
    pick(null);
    report(text);
  }
  const view = (
    <Pulse
      page={machine ? page : "hand"}
      sharedClock={
        !props.fixedDate && (!latest || latest === day) ? clock : undefined
      }
      date={day}
      fixedDate={props.fixedDate}
      onDate={props.onDate}
    />
  );
  return (
    <div className="cp-root">
      <Hub.Provider
        value={{
          page,
          body: machine ? view : null,
          list: machine ? null : view,
          day,
          manual,
          main,
          hand,
          handGroup,
          setHandGroup,
          spot,
          clearSpot: () => locate(null),
          saved: save,
          source: previous,
          listSlot,
          setListSlot,
          target,
          clearTarget: () => request(null),
          pool,
          current,
          collect: pick,
          refresh: props.poolRead.reload,
          error: props.poolRead.error || "",
        }}
      >
        {research && (
          <div className="cp-test-hint">
            本机测试 · 手选和分组可编辑，历史留样与采集设置只读
          </div>
        )}
        <Manual
          {...props}
          date={day}
          defaultDate={props.fixedDate ? props.defaultDate : day}
          onDate={(v) => {
            if (!machine) remember(v ? source() : { code: "", slot: "latest" });
            props.onDate(v);
          }}
        />
        {collect && pool && active && (
          <div className="cp">
            <Collect
              bundle={collect}
              pool={pool}
              close={() => pick(null)}
              save={save}
              reload={props.poolRead.reload}
            />
          </div>
        )}
        {notice && (
          <div className="cp-save-notice" role="status">
            <CheckCircle2 size={16} />
            {notice}
            <button
              type="button"
              onClick={() => {
                hand();
                report("");
              }}
            >
              查看观察名单
            </button>
            <button
              type="button"
              onClick={() => report("")}
              aria-label="关闭提示"
            >
              <X size={15} />
            </button>
          </div>
        )}
      </Hub.Provider>
    </div>
  );
}
