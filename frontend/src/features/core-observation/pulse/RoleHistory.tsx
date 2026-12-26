import { useState } from "react";
import { ArrowLeftRight, ChevronRight } from "lucide-react";
import type { Desk, Num } from "./model";
import { fmt, md, usePulse } from "./model";
import { Dialog, Drop, Note, P, Seg, Tag } from "./Ui";
import { Venue } from "./Members";

type Person = { id: string; name: string };
type Day = {
  date: string;
  stage: string;
  p: Num;
  issue?: string;
  cells: Person[][];
  verified: number;
};
type Frozen = Person & {
  venue: string;
  local: string[];
  direct: string[];
  ret: Num;
  loss: Num;
  worst: Num;
  ma5: string;
  ma10: string;
  state: string;
};
type Result = {
  rows: Day[];
  fixed: Frozen[];
  dates: string[];
  anchor: string | null;
  end: string | null;
};
const labels = [
  "成员趋势",
  "主板连板",
  "主板中军",
  "弹性早封",
  "理由先行",
  "理由领涨",
  "理由趋势",
];
const dateText = (v: string) => (v.includes("-") ? md(v) : v);

export default function RoleHistory({
  ctx,
  code,
  close,
}: {
  ctx: Desk;
  code: string;
  close: () => void;
}) {
  const [anchor, pick] = useState(""),
    [pool, group] = useState("all"),
    [range, set] = useState("family");
  const [tab, show] = useState("freeze");
  const request = usePulse<Result>("roles", ctx, {
    code,
    anchor,
    broad: range === "family",
  });
  const data = request.data;
  const rows =
    data?.fixed.filter(
      (x) => pool === "all" || (pool === "local" ? x.local : x.direct).length,
    ) || [];
  const first = rows[0]?.id;
  function jump(date: string) {
    close();
    ctx.jump("main", code, date, "close");
  }
  return (
    <Dialog
      title={ctx.name(code) + " · 角色变化"}
      sub="按当时收盘重建"
      onClose={close}
      large
    >
      <div className="cp-row cp-tools">
        <Seg
          value={tab}
          onChange={show}
          label="角色视图"
          options={[
            ["freeze", "固定前排"],
            ["daily", "逐日角色"],
          ]}
        />
        <Seg
          value={range}
          onChange={set}
          label="理由范围"
          options={[
            ["family", "关联题材"],
            ["local", "原题材"],
          ]}
        />
      </div>
      {!data ? (
        <Note error={request.error} reload={request.reload}>
          按交易日逐次核对封板、趋势和角色…
        </Note>
      ) : !data.rows.length ? (
        <Note>此方向在窗口内暂无已核验的收盘名册。</Note>
      ) : tab === "daily" ? (
        <>
          <div className="cp-scroll cp-role-scroll">
            <table className="cp-table cp-roles">
              <thead>
                <tr>
                  <th>收盘日</th>
                  <th>阶段</th>
                  {labels.map((n) => (
                    <th key={n}>{n}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...data.rows].reverse().map((r, j) => {
                  const prev = data.rows[data.rows.length - j - 2];
                  return (
                    <tr key={r.date}>
                      <td>
                        <button
                          className="cp-link"
                          onClick={() => jump(r.date)}
                        >
                          {md(r.date)} <ChevronRight size={12} />
                        </button>
                        <small>
                          <P v={r.p} />
                        </small>
                      </td>
                      {r.issue ? (
                        <td colSpan={8}>{r.issue}</td>
                      ) : (
                        <>
                          <td>
                            <Tag>{r.stage}</Tag>
                            {r.verified < 20 && (
                              <small>完整 {r.verified} 日</small>
                            )}
                          </td>
                          {r.cells.map((cell, i) => (
                            <td key={i}>
                              {cell.length
                                ? cell.map((x) => (
                                    <button
                                      className="cp-role-name"
                                      key={x.id}
                                      data-changed={
                                        !!prev?.cells &&
                                        prev.cells[i].length > 0 &&
                                        !prev.cells[i].some(
                                          (s) => s.id === x.id,
                                        )
                                      }
                                      onClick={() => ctx.openStock(x.id)}
                                    >
                                      {x.name}
                                    </button>
                                  ))
                                : "—"}
                            </td>
                          ))}
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="cp-footnote">
            蓝色标出上一日该角色有人、当日换入的新面孔。点击日期回到当时的收盘，点击股名在当前观察日对比。理由先行按第二次提及日期排序，成员趋势须跑赢板块并守住
            MA5 和 MA10。
          </p>
        </>
      ) : (
        <>
          <div className="cp-row cp-tools">
            <div className="cp-inline">
              <b>起点</b>
              <Drop
                label="冻结日期"
                value={anchor}
                options={[
                  ["", "自动 · " + md(data.anchor)],
                  ...[...data.dates].reverse().map((x) => [x, md(x)] as const),
                ]}
                onChange={pick}
              />
              <small>
                至 {md(data.end)} · 共 {rows.length} 只
              </small>
            </div>
            <Seg
              value={pool}
              onChange={group}
              label="前排来源"
              options={[
                ["all", "合并"],
                ["local", "成员"],
                ["direct", "理由股"],
              ]}
            />
          </div>
          {rows.length ? (
            <>
              <div className="cp-scroll cp-role-scroll">
                <table className="cp-table cp-fixed">
                  <thead>
                    <tr>
                      <th>起点个股</th>
                      <th>起点身份</th>
                      <th>起点后涨幅</th>
                      <th>距高点</th>
                      <th>最大回撤</th>
                      <th>首破 MA5</th>
                      <th>首破 MA10</th>
                      <th>当前状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <button
                            className="cp-name"
                            onClick={() => ctx.openStock(r.id)}
                          >
                            {r.name}
                            <small>
                              {r.id.slice(0, 6)} <Venue v={r.venue} />
                            </small>
                          </button>
                        </td>
                        <td>
                          <span>
                            {[
                              ...(pool === "direct" ? [] : r.local),
                              ...(pool === "local" ? [] : r.direct),
                            ].join(" · ")}
                          </span>
                        </td>
                        <td>
                          <P v={r.ret} />
                        </td>
                        <td>
                          <div className="cp-loss">
                            <i
                              style={{
                                width:
                                  fmt(Math.min(100, -(r.loss || 0) * 2)) + "%",
                              }}
                            />
                            <P v={r.loss} />
                          </div>
                        </td>
                        <td>
                          <P v={r.worst} />
                        </td>
                        <td>{dateText(r.ma5)}</td>
                        <td>{dateText(r.ma10)}</td>
                        <td>
                          <Tag>{r.state}</Tag>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > 1 && (
                <button
                  className="cp-link cp-tools"
                  onClick={() => ctx.openStock(first!, rows[1].id)}
                >
                  <ArrowLeftRight size={14} />
                  叠加比较 {rows[0].name} 和 {rows[1].name}
                </button>
              )}
            </>
          ) : (
            <Note>这一天还没有可核验的前排，可切换到有历史证据的起点。</Note>
          )}
          <details className="cp-hint">
            <summary>起点固定后，怎样判断回撤和破位</summary>
            <p>
              自动优先选近 20
              日最近一次爆发确认，再看最近一次集体走强，仍没有则回看前 5
              日。只冻结起点当时已知的成员涨幅前五、趋势、先行、同高连板、成交前排、补涨前三，以及理由领涨前五、反复提及和接力股。
            </p>
            <p>
              按最新收盘距区间最高收盘从小到大排列。最大回撤从区间内各历史高点向后计算。首破从起点下一交易日算起，后续收复也保留首次失守日。缺价或价格基准不连续时相应指标留空。
            </p>
          </details>
        </>
      )}
    </Dialog>
  );
}
