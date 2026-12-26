import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { Desk, Num } from "./model";
import { match, fmt, md, usePulse } from "./model";
import { Dialog, Find, Metric, Note, P, Paging, Seg, Tag } from "./Ui";
import { Venue } from "./Members";

type RecordRow = {
  id: string;
  name: string;
  venue: string;
  key: string;
  topic: string;
  date: string;
  start: string;
  age: number;
  volume: Num;
  multiple: Num;
  position: number;
  low: number;
  high: number;
  core: boolean;
  status: string;
  active: boolean;
  role: string | null;
  close: Num;
  p: Num;
};
type Log = {
  date: string;
  rows: RecordRow[];
  starts: number;
  completed: Record<string, number>;
  ongoing: number;
  start: string | null;
  end: string | null;
  missing: string[];
};
const promoted = ["封板升级", "补涨候选", "中军候选"];
const exited = ["满两日退出", "跌破原低", "待核退出"];
const mult = (q: Num) => (q == null ? "—" : fmt(q) + "×");

export default function LowLedger({
  ctx,
  close,
  mine,
}: {
  ctx: Desk;
  close: () => void;
  mine: boolean;
}) {
  const [scope, select] = useState(mine ? "sector" : "desk");
  const eligible =
    ctx.topic && ["concept", "industry"].includes(ctx.topic.scope);
  const k = scope === "sector" && eligible ? ctx.topic?.code : undefined;
  const q = usePulse<Log>("tracking", ctx, { code: k });
  return (
    <Dialog title="低位跟踪" sub={ctx.date} onClose={close} large>
      <div className="cp-row cp-tools">
        {eligible ? (
          <Seg
            label="低位范围"
            value={scope}
            onChange={select}
            options={[
              ["desk", "首页方向"],
              ["sector", ctx.topic!.name],
            ]}
          />
        ) : (
          <b>首页方向</b>
        )}
        <span className="cp-footnote">
          {k
            ? "单独追踪本题材的所有符合项"
            : "当日首页方向内，同一只股票只记一次"}{" "}
          · 跟踪到 {md(q.data?.end)} 收盘
        </span>
      </div>
      {q.data ? (
        <LedgerTable
          key={[k, ctx.date, ctx.slot].join("-")}
          data={q.data}
          ctx={ctx}
          close={close}
        />
      ) : (
        <Note reload={q.reload} error={q.error}>
          按放量日的原始高低点逐日核对…
        </Note>
      )}
    </Dialog>
  );
}

function LedgerTable({
  data: d,
  ctx,
  close,
}: {
  data: Log;
  ctx: Desk;
  close: () => void;
}) {
  const [when, period] = useState("day"),
    [tab, group] = useState("all"),
    [term, find] = useState(""),
    [page, move] = useState(0);
  const size = 12;
  const rows = when === "day" ? d.rows.filter((t) => t.date === d.end) : d.rows;
  const groups = [
    ["all", "全部", rows],
    ["new", "新观察", rows.filter((r) => !r.age)],
    [
      "keep",
      "续看",
      rows.filter(
        (r) =>
          r.age && !promoted.includes(r.status) && !exited.includes(r.status),
      ),
    ],
    ["up", "升级", rows.filter((r) => promoted.includes(r.status))],
    ["exit", "退出", rows.filter((r) => exited.includes(r.status))],
  ] as const;
  const list = (groups.find((g) => g[0] === tab)?.[2] || rows).filter((r) =>
    match(term, r.name, r.id, r.date, r.topic, r.status),
  );
  const sum = (states: string[]) =>
    states.reduce((v, s) => v + (d.completed[s] || 0), 0);
  function go(r: RecordRow, date: string) {
    close();
    ctx.jump("main", r.key, date, "close");
  }
  return (
    <>
      <div className="cp-ledger-count">
        <Metric label={md(d.start) + " – " + md(d.end) + " 入列"}>
          {d.starts} 次
        </Metric>
        <Metric label="仍在观察">{d.ongoing}</Metric>
        <Metric label="封板或角色升级">{sum(promoted)}</Metric>
        <Metric label="跌破原低">{d.completed["跌破原低"] || 0}</Metric>
        <Metric label="满两日退出">{d.completed["满两日退出"] || 0}</Metric>
        <Metric label="缺数待核">{d.completed["待核退出"] || 0}</Metric>
      </div>
      <div className="cp-row cp-tools">
        <Seg
          label="记录日期"
          value={when}
          onChange={(v) => {
            period(v);
            group("all");
            move(0);
          }}
          options={[
            ["day", "当日记录"],
            ["all", "历次变化"],
          ]}
        />
        <Find
          label="名称、代码、日期或状态"
          value={term}
          onChange={(v) => {
            find(v);
            move(0);
          }}
        />
      </div>
      <Seg
        plain
        label="低位变化"
        value={tab}
        onChange={(v) => {
          move(0);
          group(v);
        }}
        options={groups.map(([k, t, rs]) => [k, t, rs.length])}
      />
      {list.length ? (
        <div className="cp-scroll">
          <table className="cp-table cp-low-table">
            <thead>
              <tr>
                <th>股票</th>
                <th>上市板</th>
                <th>原题材</th>
                <th>放量日</th>
                <th>原低 / 原高</th>
                <th>对昨量 / 对 5 日均量</th>
                <th>核验日</th>
                <th>收盘</th>
                <th>变化</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(size * page, size * (page + 1)).map((r) => (
                <tr key={r.date + r.id}>
                  <td>
                    <button
                      className="cp-name"
                      onClick={() => ctx.openStock(r.id)}
                    >
                      {r.name}
                      <small>{r.id.slice(0, 6)}</small>
                    </button>
                  </td>
                  <td>
                    <Venue v={r.venue} />
                  </td>
                  <td>
                    {r.topic}
                    {!r.active && <small>当日未上首页</small>}
                  </td>
                  <td>
                    <button onClick={() => go(r, r.start)} className="cp-link">
                      {md(r.start)} <ArrowUpRight size={12} />
                    </button>
                    <small>位置 {fmt(r.position, 1)}%</small>
                  </td>
                  <td>
                    {fmt(r.low)} / {fmt(r.high)}
                  </td>
                  <td>
                    {mult(r.multiple)} / {mult(r.volume)}
                  </td>
                  <td>
                    <button onClick={() => go(r, r.date)} className="cp-link">
                      {md(r.date)}
                    </button>
                  </td>
                  <td>
                    {fmt(r.close)}
                    <small>
                      <P v={r.p} />
                    </small>
                  </td>
                  <td>
                    <Tag
                      color={
                        exited.includes(r.status)
                          ? "down"
                          : promoted.includes(r.status)
                            ? "cyan"
                            : "neutral"
                      }
                    >
                      {r.status}
                    </Tag>
                    {r.core && <small>入选重点</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Note>此范围未见可核验的记录。可切换到历次变化。</Note>
      )}
      <Paging page={page} limit={size} total={list.length} set={move} />
      <p className="cp-footnote">
        上方合计按入列次数统计，表中按每次收盘列出变化。放量日须收红且未封板，前收盘位于此前
        20 日区间底部 35% 内，量达到前一日 2 倍或前 5 日均量 3
        倍。锁定放量日高低点，接下来两个交易日逐次检查。先核对破低、封板和角色升级，满两天未升级则退出，退出当天不重入。
      </p>
      {!!d.missing.length && (
        <p className="cp-footnote">
          以下收盘未核验全部证据，缺口不当作零处理。
          {d.missing.map(md).join("、")}
        </p>
      )}
    </>
  );
}
