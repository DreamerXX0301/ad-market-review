import { useEffect, useLayoutEffect, useState } from "react";
import { briefLink, coreLink, hashParts, isBrief, topicKey } from "./routes";
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  RefreshCw,
} from "lucide-react";
import { useHub } from "./Hub";
import {
  count,
  md,
  pct,
  time,
  usePulse,
  type Anchor,
  type Num,
  type Stamp,
  type Summary,
} from "./model";
import { Note, P, Tag } from "./Ui";
import "./brief.css";

type Role = {
  role: string;
  count: number;
  why: string;
  people: {
    id: string;
    name: string;
    p: Num;
    venue: string;
    direct: boolean;
  }[];
};
type Closing = Pick<Summary, "p" | "h" | "relay" | "stage"> & {
  date: string;
  phase: string;
};
type Chapter = {
  trail: Closing[];
  signal: Summary;
  decision: string;
  next: string;
  comment: string;
  roles: Role[];
  anchors: Anchor[];
  memberDate: string | null;
  historical: boolean;
};
type Recap = Stamp & {
  sections: Chapter[];
  changes: Summary[];
  conclusion: string;
};
type Anchored = {
  anchors: Anchor[];
  signal: Summary;
  open: (x: string) => void;
};

export function AnchorProof({ anchors, signal: s, open }: Anchored) {
  if (!anchors.length) return null;
  const known = anchors.filter((q) => q.draw != null);
  const fell = known.filter((q) => q.fallen);
  const n = anchors.length,
    threshold = Math.ceil((2 * n) / 3);
  return (
    <details className="cp-anchor" key={s.code}>
      <summary>
        <Crosshair size={14} />
        <span>
          {md(s.anchorDate)} 锚定前排 {n} 只
        </span>
        <span>
          {known.length === n
            ? "明显回撤 " + fell.length + "/" + n
            : "已核 " + known.length + "/" + n + " · 暂缓判断"}
        </span>
        <ChevronDown size={14} />
      </summary>
      <div className="cp-anchor-grid">
        {anchors.map((q) => (
          <button key={q.id} type="button" onClick={() => open(q.id)}>
            <span>
              <b>{q.name}</b>
              <P v={q.draw} />
            </span>
            <small>
              {q.draw == null
                ? "缺少连续报价"
                : q.fallen
                  ? "已明显回撤"
                  : "未达阈值"}{" "}
              · 阈值 −{q.threshold}%
            </small>
          </button>
        ))}
      </div>
      <p>
        按当时的连板高度、来源报时和成交额选至多 6
        只。概念优先取涨停原文印证的成员，确认时重新锚定。相对锚定以来最高收盘，主板回撤
        6%、创业板和科创板 9%、北交所 12% 记明显回撤。价格基准变化时重新累计。
      </p>
      <p>
        退潮后须全部可核，至少 {threshold}{" "}
        只明显回撤且未恢复共同响应才判补跌退出。这里只检查锚定的前排，不代表全板块都已补跌。未确认的观察方向按
        3 个有效收盘另行判断。
      </p>
    </details>
  );
}

function RecentCloses({ trail }: { trail: Closing[] }) {
  if (trail.length < 2) return null;
  return (
    <div className="cp-brief-trail">
      <table aria-label="最近收盘阶段和封板变化">
        <thead>
          <tr>
            <th scope="col">收盘</th>
            {trail.map((t) => (
              <th key={t.date} scope="col">
                {md(t.date)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">阶段</th>
            {trail.map((t) => (
              <td key={t.date} title={t.stage}>
                {t.phase}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">涨幅</th>
            {trail.map((t) => (
              <td key={t.date}>
                <P v={t.p} />
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">涨停</th>
            {trail.map((t) => (
              <td key={t.date}>{count(t.h)}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">接力</th>
            {trail.map((t) => (
              <td key={t.date}>{count(t.relay)}</td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function closingNote(data: Recap, item: Chapter) {
  const s = item.signal;
  const lines = [
    data.date + " · 盘后总结 · " + s.name + " " + pct(s.p),
    data.conclusion,
    s.phase + " · " + s.stage + "　" + item.comment,
    item.decision + "。" + item.next,
  ];
  if (item.trail.length > 1)
    lines.push(
      "近期收盘　" +
        item.trail
          .map((t) => md(t.date) + " " + t.phase + " " + pct(t.p))
          .join(" / "),
    );
  for (const r of item.roles) {
    const names =
      r.people.map((p) => p.name + " " + pct(p.p)).join("、") || "待核";
    lines.push(
      r.role +
        "　" +
        names +
        (r.count > r.people.length ? " 等 " + r.count + " 只" : "") +
        "。" +
        r.why,
    );
  }
  if (item.anchors.length)
    lines.push(
      md(s.anchorDate) +
        " 锚定前排，距锚定以来最高收盘的回撤　" +
        item.anchors
          .map(
            (a) =>
              a.name + " " + pct(a.draw) + "（阈值 −" + a.threshold + "%）",
          )
          .join("、"),
    );
  lines.push(
    "收盘档 " +
      time(data.available) +
      " · " +
      (item.historical ? "历史名册" : "当时留存名册") +
      " " +
      md(item.memberDate) +
      " · 涨停与接力不含 ST。首封按可核验记录比较，盘后补充未用于盘中判断。",
  );
  return lines.join("\n");
}

function CopyBrief({ data, item }: { data: Recap; item: Chapter }) {
  const [state, set] = useState<"ready" | "copied" | "select">("ready");
  const text = closingNote(data, item);
  useEffect(() => {
    if (state !== "copied") return;
    const id = window.setTimeout(() => set("ready"), 2000);
    return () => window.clearTimeout(id);
  }, [state]);
  return (
    <div className="cp-brief-copy">
      <button
        className="cp-link"
        type="button"
        onClick={async () => {
          if (state === "select") {
            set("ready");
            return;
          }
          try {
            await navigator.clipboard.writeText(text);
            set("copied");
          } catch {
            set("select");
          }
        }}
      >
        {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
        <span aria-live="polite">
          {state === "copied"
            ? "已复制"
            : state === "select"
              ? "收起文字"
              : "复制本题材总结"}
        </span>
      </button>
      {state === "select" && (
        <textarea
          aria-label="可选择复制的盘后总结"
          rows={6}
          readOnly
          value={text}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </div>
  );
}

// The report and the list share the observation day. Direct links must not
// open a closing report while a historical intraday slot is pinned.
export function useBriefSection<T extends string>(active: boolean) {
  type View = T | "members" | "close";
  const hub = useHub();
  const [section, set] = useState<View>(() =>
    active && typeof window !== "undefined" && isBrief(window.location.hash)
      ? "close"
      : "members",
  );
  useLayoutEffect(() => {
    if (!active) return;
    function read() {
      const hash = window.location.hash;
      const { route, q } = hashParts(hash);
      if (route !== "core-observation" || q.has("view") || q.has("pulse"))
        return;
      set((prev) =>
        isBrief(hash) ? "close" : prev === "close" ? "members" : prev,
      );
    }
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [active]);
  function change(next: View) {
    set(next);
    const hash = window.location.hash;
    const { route, q } = hashParts(hash);
    if (
      !active ||
      route !== "core-observation" ||
      q.has("view") ||
      q.has("pulse")
    )
      return;
    const close = next === "close";
    if (close === isBrief(hash)) return;
    const day = q.get("date") ?? undefined;
    const url = close
      ? briefLink(day, topicKey(q))
      : coreLink("manual", day, topicKey(q), day ? "close" : undefined);
    // Leaving a topic already added a history entry via the workbench.
    if (hub?.body) window.history.replaceState(window.history.state, "", url);
    else window.location.hash = url;
  }
  return [section, change] as const;
}

function briefTopic() {
  if (typeof window === "undefined") return "";
  return topicKey(hashParts(window.location.hash).q);
}

export function SessionBrief({
  date,
  today,
}: {
  date: string;
  today?: string;
}) {
  const hub = useHub();
  const [key, choose] = useState(briefTopic);
  useLayoutEffect(() => {
    const read = () => {
      if (isBrief(window.location.hash)) choose(briefTopic());
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  function selectChapter(code: string) {
    choose(code);
    const hash = window.location.hash;
    if (!isBrief(hash)) return;
    const day = hashParts(hash).q.get("date") ?? undefined;
    window.history.replaceState(window.history.state, "", briefLink(day, code));
  }
  const q = usePulse<Recap>(
    "recap",
    { date, slot: "close", revision: date },
    {},
    !!date,
  );
  const data = q.data?.date === date && !q.error ? q.data : null;
  const waiting = !!today && date === today && !data?.known;
  const reload = q.reload;
  useEffect(() => {
    if (!waiting) return;
    const tick = () => {
      if (document.hidden) return;
      const parts = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date());
      if (Number(parts.find((v) => v.type === "hour")?.value) >= 15) reload();
    };
    const id = window.setInterval(tick, 60000);
    return () => window.clearInterval(id);
  }, [waiting, reload]);
  const list = data?.sections || [];
  const item = list.find((r) => r.signal.code === key) || list[0];
  const s = item?.signal;
  const open = (id?: string) => hub?.main(s?.code, "close", id);
  return (
    <section className="cp cp-brief" aria-label="盘后主线总结">
      <div className="cp-row">
        <h3>
          盘后主线判断<small>{md(date)} · 全市场</small>
        </h3>
        <div className="cp-inline">
          {data?.available && <small>收盘档 {time(data.available)}</small>}
          <button
            className="cp-icon"
            type="button"
            onClick={q.reload}
            disabled={q.loading}
            aria-label="重新核验总结"
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>
      {q.error ? (
        <Note error={q.error} reload={q.reload} />
      ) : !data ? (
        <Note>正在核对收盘、涨停时间与成员名册…</Note>
      ) : data.issue ? (
        <p>{waiting ? "当日收盘尚未发布，发布后自动核验。" : data.issue}</p>
      ) : (
        <>
          <div className="cp-brief-lede">
            <strong>{data.conclusion}</strong>
            <div className="cp-inline">
              {["观察", "核心", "分歧", "退潮", "退出"].map((phase) => (
                <span key={phase}>
                  {phase}{" "}
                  <b>{list.filter((r) => r.signal.phase === phase).length}</b>
                </span>
              ))}
            </div>
          </div>
          {item && s ? (
            <>
              {key && s.code !== key && (
                <p>所选题材当日未列入跟踪，当前展示{s.name}。</p>
              )}
              <div className="cp-chapters" role="group" aria-label="总结题材">
                {list.map(({ signal: r }) => (
                  <button
                    key={r.code}
                    type="button"
                    onClick={() => selectChapter(r.code)}
                    aria-pressed={r === s}
                  >
                    <b>{r.name}</b> <Tag>{r.phase}</Tag>
                  </button>
                ))}
              </div>
              <div className="cp-brief-body">
                <div className="cp-brief-call">
                  <div className="cp-row">
                    <h2>
                      {s.name}　<P v={s.p} />
                    </h2>
                    <Tag>{s.stage}</Tag>
                  </div>
                  <p>{item.comment}</p>
                  <div className="cp-brief-next">
                    <b>{item.decision}</b>
                    <p>{item.next}</p>
                  </div>
                  <RecentCloses trail={item.trail} />
                  <AnchorProof signal={s} anchors={item.anchors} open={open} />
                  <div className="cp-row">
                    <small>
                      {item.historical ? "历史名册" : "当时留存名册"}{" "}
                      {md(item.memberDate)}
                    </small>
                    {hub && (
                      <button
                        type="button"
                        className="cp-link"
                        onClick={() => open()}
                      >
                        全部成员与分时 <ArrowRight size={14} />
                      </button>
                    )}
                  </div>
                  <CopyBrief key={s.code} data={data} item={item} />
                </div>
                <div className="cp-brief-roles">
                  {item.roles.map((r) => (
                    <div key={r.role}>
                      <b>{r.role}</b>
                      <div>
                        <div className="cp-inline">
                          {r.people.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="cp-link"
                              disabled={!hub}
                              aria-label={p.name}
                              title={
                                p.venue +
                                " · " +
                                p.id +
                                (s.scope === "concept"
                                  ? p.direct
                                    ? " · 原文提及"
                                    : " · 原文未核实该题材"
                                  : "")
                              }
                              onClick={() => open(p.id)}
                            >
                              {p.name} <P v={p.p} />
                            </button>
                          ))}
                          {r.count > r.people.length && (
                            <small>等 {count(r.count)} 只</small>
                          )}
                          {!r.count && <small>暂无确认</small>}
                        </div>
                        <small>{r.why}</small>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <small className="cp-brief-foot">
                涨停与接力不含
                ST。首封只比较有明确首封记录的收盘涨停成员。题材首封进一步要求涨停原文提及该题材。盘后补充不参与盘中、入池和阶段判断。角色可重合，先后顺序不能证明带动关系。
              </small>
            </>
          ) : (
            <Note>当天没有达到跟踪门槛的题材。</Note>
          )}
        </>
      )}
    </section>
  );
}
