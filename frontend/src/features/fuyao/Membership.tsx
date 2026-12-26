import { Layers3 } from "lucide-react";
import type { Row } from "../../lib/api";
import { LocalSource, Collect, State } from "./LocalSource";
import { boardGroups, stamp, stockPattern } from "./review";

export function Membership({
  symbol,
  known = [],
}: {
  symbol: string;
  known?: Row[];
}) {
  return (
    <LocalSource scope="current" symbol={symbol} section="boards">
      {(read) => {
        const section = read.data?.sections?.boards;
        const boards: Row[] | undefined = section?.items.find(
          (r: Row) => r.id === symbol,
        )?.indexes;
        const groups = boardGroups(boards || [], known);
        const extra = groups.reduce((n, g) => n + g.rows.length, 0);
        return (
          <div className="source-members">
            <div className="source-head">
              <strong>
                <Layers3 size={14} />
                {boards?.length
                  ? extra
                    ? "补充 " + extra + " 项"
                    : "归属已匹配"
                  : "当前板块"}
              </strong>
              <span
                className="source-meta"
                title={
                  boards
                    ? stamp(section.fetched_at_ms) +
                      (section.via_batch ? " · 来自批量查询" : " · 单股查询")
                    : undefined
                }
              >
                {boards
                  ? "同花顺 · " + stamp(section.fetched_at_ms).slice(5, 16)
                  : "同花顺"}
              </span>
              <Collect read={read} action="membership">
                {boards ? "更新" : "查询归属"}
              </Collect>
            </div>
            {!!boards?.length && (
              <>
                {extra !== boards.length && (
                  <div className="source-meta">
                    共 {boards.length} 项 · 已匹配 {boards.length - extra}{" "}
                    项同源代码
                  </div>
                )}
                {groups.map(({ label, rows }) => (
                  <div className="source-kind" data-kind={label} key={label}>
                    <b>
                      {label}
                      <small>{rows.length}</small>
                    </b>
                    <div>
                      {rows.slice(0, 5).map((b) => (
                        <span key={b.code} title={b.name + " · " + b.code}>
                          {b.name}
                        </span>
                      ))}
                      {rows.length > 5 && (
                        <details>
                          <summary>另 {rows.length - 5} 项</summary>
                          <div>
                            {rows.slice(5).map((b) => (
                              <span
                                key={b.code}
                                title={b.name + " · " + b.code}
                              >
                                {b.name}
                              </span>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                ))}
              </>
            )}
            {boards && !boards.length && (
              <p className="source-note">未返回板块，归属待核。</p>
            )}
            <State read={read} parts={["boards"]} />
          </div>
        );
      }}
    </LocalSource>
  );
}

export function BatchMembership({ rows }: { rows: Row[] }) {
  const codes = [
    ...new Set<string>(
      rows.map((r) => r.instrument_id).filter((id) => stockPattern.test(id)),
    ),
  ];
  if (!codes.length || codes.length > 100) return null;
  return (
    <LocalSource scope="boards">
      {(read) => {
        const section = read.data?.sections?.boards;
        const matches: Row[] = (section?.items || []).filter((r: Row) =>
          codes.includes(r.id),
        );
        const received = matches.filter((row) => row.received).length;
        return (
          <div className="watch-members">
            <div className="source-head">
              <Collect
                read={read}
                action="boards"
                codes={codes}
                title="一次请求核对本页股票当前板块，使用同花顺额度"
              >
                核对本页 {codes.length} 只股票的板块
              </Collect>
              {matches.length > 0 && (
                <span className="source-meta">
                  {stamp(section.fetched_at_ms).slice(5, 16)} · 上批已返回本页{" "}
                  {received} 只 · 见「基准与归属」
                </span>
              )}
            </div>
            {received < matches.length && (
              <span className="source-note">
                部分股票未返回，保留先前归属和采集时间。
              </span>
            )}
            <State read={read} parts={["boards"]} />
          </div>
        );
      }}
    </LocalSource>
  );
}
