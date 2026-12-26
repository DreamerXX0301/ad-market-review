import { useState } from "react";
import { ArrowDownWideNarrow } from "lucide-react";
import type { Desk, Chain, ChainRow } from "./model";
import { fmt, match, usePulse } from "./model";
import { Dialog, Drop, Find, Note, Paging, P, Seg, Tag } from "./Ui";
import { Venue } from "./Members";

type Props = {
  ctx: Desk;
  code: string;
  initial?: "all" | "trend" | "limits";
  close: () => void;
};
export default function Compare({ ctx, code, initial, close }: Props) {
  const [broad, scope] = useState("family"),
    [tab, set] = useState<string>(initial || "all"),
    [sort, order] = useState("ret20");
  const [q, find] = useState(""),
    [venue, board] = useState(""),
    [page, move] = useState(0);
  const req = usePulse<Chain>("chain", ctx, {
    code,
    broad: broad === "family",
  });
  const data = req.data,
    rows = data?.rows || [];
  const groups: Record<string, ChainRow[]> = {
    all: rows,
    member: rows.filter((t) => t.themes.length),
    local: rows.filter((t) => !t.outside),
    reason: rows.filter((t) => t.reasons.length),
    direct: rows.filter((t) => t.mentions),
    trend: rows.filter((t) => t.trend && (!t.outside || t.mentions)),
    limits: rows.filter((t) => t.hit),
  };
  const valid = groups[tab].filter(
    (t) =>
      (!venue || venue === t.venue) &&
      match(q, t.id, t.name, ...t.reasons.map((y) => y.why)),
  );
  const key = sort as "ret5" | "ret10" | "ret20" | "p" | "amount" | "height";
  valid.sort(
    (a, b) =>
      (b[key] ?? -Infinity) - (a[key] ?? -Infinity) || a.id.localeCompare(b.id),
  );
  const size = 16;
  return (
    <Dialog
      large
      title={ctx.name(code) + " · 全链强弱"}
      sub={ctx.date}
      onClose={close}
    >
      <div className="cp-row cp-tools">
        <Seg
          label="题材范围"
          options={[
            ["family", "相关题材"],
            ["one", "仅本方向"],
          ]}
          value={broad}
          onChange={(k) => {
            scope(k);
            move(0);
          }}
        />
        <div className="cp-inline">
          <Find
            label="股票、代码或封板原文"
            value={q}
            onChange={(v) => {
              find(v);
              move(0);
            }}
          />
          <Drop
            label="按上市板"
            options={[
              ["", "全部上市板"],
              ["主板", "主板"],
              ["创业板", "创业板"],
              ["科创板", "科创板"],
              ["北交所", "北交所"],
            ]}
            value={venue}
            onChange={(k) => {
              board(k);
              move(0);
            }}
          />
          <Drop
            label="比较排序"
            options={[
              ["ret20", "20 日涨幅"],
              ["ret10", "10 日涨幅"],
              ["ret5", "5 日涨幅"],
              ["p", "当日涨幅"],
              ["height", "连板高度"],
              ["amount", "成交额"],
            ]}
            value={sort}
            onChange={(v) => {
              order(v);
              move(0);
            }}
          />
        </div>
      </div>
      {data ? (
        <>
          <div className="cp-row cp-tools">
            <Seg
              plain
              label="比较列表"
              value={tab}
              onChange={(k) => {
                set(k);
                move(0);
              }}
              options={Object.entries({
                all: "全范围",
                member: "成员",
                local: "本方向成员",
                reason: "关联理由",
                direct: "直接提及",
                trend: "趋势观察",
                limits: "当档涨停",
              }).map(([k, v]) => [k, v, groups[k].length])}
            />
          </div>
          <details className="cp-hint">
            <summary>
              {Object.keys(data.topics).length} 个方向 · 完整核验{" "}
              {data.verified} 日
              {data.verified < 20 ? "，缺档仅计已核实个股" : ""} · 查看范围
            </summary>
            <p>{Object.values(data.topics).join("、")}</p>
            <p>
              题材链按业务名称及关联词合并，未归组时看成员交集。原文提及和历史成员分开统计。趋势观察要求近
              20 日至少两次非 ST 封板，区间收涨、守住 MA5，排除异动清单。
            </p>
          </details>
          <div className="cp-scroll">
            <table className="cp-table cp-ranks">
              <thead>
                <tr>
                  <th>名次</th>
                  <th>股票</th>
                  <th>上市板</th>
                  {[
                    ["p", "当日"],
                    ["ret5", "5 日"],
                    ["ret10", "10 日"],
                    ["ret20", "20 日"],
                  ].map(([k, t]) => (
                    <th key={k}>
                      <button
                        className="cp-sort"
                        onClick={() => {
                          order(k);
                          move(0);
                        }}
                      >
                        {t}
                        {k === sort && <ArrowDownWideNarrow size={12} />}
                      </button>
                    </th>
                  ))}
                  <th>提及 / 封板</th>
                  <th>距 10 日高</th>
                  <th>成交额 · 亿</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {valid.slice(size * page, size * (page + 1)).map((r, i) => (
                  <tr
                    key={r.id}
                    className="cp-hit"
                    onClick={() => ctx.openStock(r.id)}
                  >
                    <td>{page * size + i + 1}</td>
                    <td>
                      <button className="cp-name">
                        {r.name}
                        <small>{r.id.split(".")[0]}</small>
                      </button>
                    </td>
                    <td>
                      <Venue v={r.venue} />
                    </td>
                    <td>
                      <P v={r.p} />
                    </td>
                    <td>
                      <P v={r.ret5} />
                    </td>
                    <td>
                      <P v={r.ret10} />
                    </td>
                    <td>
                      <b>
                        <P v={r.ret20} />
                      </b>
                    </td>
                    <td>
                      {r.reasons.length} / {r.hitDays}
                    </td>
                    <td>
                      <P v={r.draw} />
                    </td>
                    <td>{fmt(r.amount)}</td>
                    <td>
                      <Tag>
                        {r.check
                          ? "仅核对"
                          : r.hit
                            ? r.height && r.height > 1
                              ? r.height + " 连板"
                              : "涨停"
                            : r.ma && r.close
                              ? r.close >= r.ma
                                ? "守住 MA5"
                                : "失守 MA5"
                              : "未核验"}
                      </Tag>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {valid.length === 0 && <Note>所选范围没有匹配的个股</Note>}
          <Paging page={page} total={valid.length} limit={size} set={move} />
        </>
      ) : (
        <Note error={req.error} reload={req.reload} />
      )}
    </Dialog>
  );
}
