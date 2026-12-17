import { useMemo, useRef, useState } from "react";
import { createStockNavigation } from "../../components/stockNavigation";
import { compactQuantity, num } from "../../lib/format";
import {
  buildDailyMainlineDisplay,
  directionOrigin,
  placementLabel,
  placementTime,
  type MainlineSourceItem,
} from "../market/dailyMainlinePresentation";
import {
  Change,
  DataRows,
  FindInput,
  Fold,
  Head,
  Note,
  Seg,
} from "./Prototype";
import { StockName } from "./DeskList";
import LadderSamples from "./LadderSamples";
import {
  heightText,
  ladderTags,
  type LadderActions,
} from "./DeskLadderEvidence";
import {
  mainlineGroups,
  mainlineLevels,
  type MainlineScope,
  type MainlineLevel,
} from "./DeskLadderMainlineData";
import "./DeskLadderMainlines.css";

function SourceReason({ item }: { item: MainlineSourceItem }) {
  const { evidence, sourceReason } = item;
  return (
    <div className="mainline-reason">
      {evidence.manual_override && (
        <span
          className="tag amber"
          title={placementTime(evidence.manual_override)}
        >
          {placementLabel(evidence.manual_override)}
        </span>
      )}
      {sourceReason
        ? sourceReason
            .split(/([+＋])/)
            .map((part, i) =>
              evidence.matched_tags.includes(part.trim()) ? (
                <mark key={i}>{part}</mark>
              ) : (
                part
              ),
            )
        : "未披露"}
    </div>
  );
}

export default function DeskLadderMainlines({
  actions: a,
}: {
  actions: LadderActions;
}) {
  const { date, data, main, onStock } = a;
  const plan = useMemo(
    () =>
      buildDailyMainlineDisplay(
        date,
        main,
        data.system_mainlines,
        data.snapshot_id,
      ),
    [date, main, data],
  );
  const [range, changeRange] = useState<MainlineScope>("primary");
  const [chosen, pick] = useState({ primary: "", related: "" });
  const [query, find] = useState("");
  const [sampleKey, openSamples] = useState<string | null>(null);
  const [board, filter] = useState<MainlineLevel>("all");
  const details = useRef<HTMLElement>(null);
  const groups = useMemo(
    () => mainlineGroups(plan, range, query, data.search_names),
    [plan, range, query, data],
  );
  const active = groups.find((g) => g.key === chosen[range]) ?? groups[0];
  const samples = sampleKey
    ? mainlineGroups(plan, range, "").find((g) => g.key === sampleKey)
    : undefined;
  const levels = mainlineLevels(active?.items ?? []);
  const selection = levels[board].length ? board : "all";
  const candidates = levels[selection];
  const scope = JSON.stringify([
    date,
    data.snapshot_id,
    range,
    active?.key,
    query,
    selection,
  ]);
  const tags = (v: MainlineSourceItem) =>
    ladderTags(v.stock, date, data.snapshot_id).filter(
      (t) => t.dimension !== "height",
    );
  const select = (key: string) => {
    pick((s) => ({ ...s, [range]: key }));
    filter("all");
    requestAnimationFrame(() => {
      const el = details.current,
        top = el?.getBoundingClientRect().top;
      if (el && top != null && (top < 60 || top > window.innerHeight * 0.5))
        el.scrollIntoView({ block: "start" });
    });
  };
  const search = (value: string) => {
    find(value);
    filter("all");
  };
  if (!plan.available)
    return (
      <Note>
        {data.system_mainlines?.reason ||
          "主线分组与所选日期或行情版本不符，暂不能展示。"}
      </Note>
    );
  const boardFilters: [MainlineLevel, string][] = [
    ["all", "全部 " + levels.all.length],
  ];
  if (levels.streak.length)
    boardFilters.push(["streak", "连板 " + levels.streak.length]);
  if (levels.first.length)
    boardFilters.push(["first", "首板 " + levels.first.length]);
  if (levels.unknown.length)
    boardFilters.push(["unknown", "高度待核 " + levels.unknown.length]);
  return (
    <>
      <div className="ladder-grid daily-mainlines">
        <aside className="ladder-rail">
          <section
            className="card ladder-directions expanded"
            data-desk-section="当日主线"
            onClickCapture={(event) => {
              const box =
                event.target instanceof Element &&
                event.target.closest("th")?.closest(".tablebox");
              if (box) box.scrollTop = 0;
            }}
          >
            <Head title="当日主线">
              <Seg
                micro
                label="分组口径"
                value={range}
                items={[
                  ["primary", "主归类"],
                  ["related", "来源关联"],
                ]}
                onChange={(next) => {
                  changeRange(next);
                  search("");
                }}
              />
            </Head>
            <div className="ladder-find">
              <FindInput
                value={query}
                label="筛选方向或股票"
                placeholder="方向、股票、代码或涨停原因"
                change={search}
              />
            </div>
            <DataRows
              key={range + query}
              caption="当日主线方向"
              heads={["方向", "涨停", "最高板"]}
              rows={groups}
              size={groups.length || 1}
              classes="mainline-directions"
              sortBy={[(g) => g.name, (g) => g.items.length, (g) => g.high]}
              rowKey={(g) => g.key}
              cells={(g) => [
                <div className="ladder-direction">
                  <span>
                    <button
                      className="ladder-direction-name"
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={"查看" + g.name + " " + date + "归类涨停股"}
                      onClick={() => openSamples(g.key)}
                    >
                      {g.name}
                    </button>
                    {groups.some(
                      (other) => other.key !== g.key && other.name === g.name,
                    ) && (
                      <small>
                        {" "}
                        ·{" "}
                        {directionOrigin(
                          g.key,
                          g.items[0].evidence.manual_override?.kind,
                        )}
                      </small>
                    )}
                    {g.type === "重点" && (
                      <small className="mainline-key">重点</small>
                    )}
                  </span>
                  {g.high && g.high > 1 && (
                    <small>
                      {g.leaders
                        .slice(0, 2)
                        .map((r) => r.name)
                        .join("、")}
                      {g.leaders.length > 2 && " 等"}
                    </small>
                  )}
                </div>,
                <button
                  type="button"
                  className="ladder-direction-filter"
                  aria-pressed={g === active}
                  aria-label={
                    "筛选" + g.name + "涨停股 " + g.items.length + " 只"
                  }
                  onClick={() => select(g.key)}
                >
                  {g.items.length}
                </button>,
                <span className={g.high && g.high > 1 ? "up" : ""}>
                  {g.high === 1 ? "首板" : g.high ? g.high + " 板" : "—"}
                </span>,
              ]}
              empty={
                query ? undefined : (
                  <div className="pad">
                    <Note>
                      此日没有可核验的
                      {range === "related" ? "来源关联" : "主归类"}。
                    </Note>
                  </div>
                )
              }
              reset={query ? () => search("") : undefined}
            />
            <div className="footnote">
              点名称看完整涨停名单，点其余区域筛选。
              {range === "related"
                ? "同股可关联多个方向，家数不累加。"
                : "主归类每股仅计一次。"}
            </div>
          </section>
        </aside>
        <section
          ref={details}
          className="card ladder-list mainline-detail"
          data-desk-section="主线个股"
        >
          {active ? (
            <>
              <Head
                title={active.name}
                side={
                  <>
                    {active.type !== "个股线索" && (
                      <span
                        className={active.type === "重点" ? "tag amber" : "tag"}
                      >
                        {active.type}
                      </span>
                    )}
                    {active.manual > 0 && (
                      <span className="tag amber">
                        手工归类 {active.manual}
                      </span>
                    )}
                  </>
                }
              >
                <Seg
                  label="按主线板高筛选"
                  items={boardFilters}
                  value={selection}
                  onChange={filter}
                />
              </Head>
              <div className="mainline-summary">
                {active.high && active.high > 1 ? (
                  <>
                    <span>方向高标</span>
                    <strong className="up">{heightText(active.high)}</strong>
                    {active.leaders.map((r) => (
                      <button
                        className="link ink"
                        key={r.instrument_id}
                        type="button"
                        onClick={() =>
                          a.inspect(
                            r,
                            createStockNavigation(active.leaders, {
                              source: "market",
                              entry: "profile",
                              label: active.name + " · 方向高标",
                              scopeKey: scope + "|leaders",
                              asOf: date,
                            }),
                          )
                        }
                        title="查看板型证据"
                      >
                        {r.name}
                      </button>
                    ))}
                  </>
                ) : (
                  <span>
                    {active.high === 1 ? "已核板高均为首板" : "板高尚未核实"}
                  </span>
                )}
                {query && (
                  <button
                    className="link"
                    type="button"
                    onClick={() => search("")}
                  >
                    清除搜索
                  </button>
                )}
              </div>
              <DataRows
                key={scope}
                caption={active.name + " · 主线个股"}
                rows={candidates}
                rowKey={(v) => v.stock.instrument_id}
                heads={[
                  "股票",
                  "板高",
                  "收盘价",
                  "涨跌幅",
                  "首次封板",
                  "成交额",
                  "来源原因",
                  "板型标签",
                  "依据",
                ]}
                classes="table-pinned mainline-stocks"
                align={{ 6: "left", 7: "left" }}
                sortBy={[
                  (v) => v.stock.name,
                  (v) => v.height,
                  (v) => v.stock.close,
                  (v) => v.stock.change_pct,
                  (v) => v.stock.first_limit_time,
                  (v) => v.stock.amount,
                  (v) => v.sourceReason,
                  (v) =>
                    tags(v)
                      .map((t) => t.label)
                      .join(" "),
                  null,
                ]}
                cells={(v, _i, ordered) => {
                  const r = v.stock,
                    labels = tags(v),
                    rows = ordered.map((item) => item.stock);
                  const context = {
                    source: "market" as const,
                    entry: "profile" as const,
                    label: active.name,
                    scopeKey:
                      scope +
                      "|" +
                      rows.map(({ instrument_id }) => instrument_id).join(","),
                    asOf: date,
                  };
                  return [
                    <StockName
                      row={r}
                      rows={rows}
                      scope={context.scopeKey}
                      date={date}
                      onStock={onStock}
                      label={active.name}
                      showHeight={false}
                    />,
                    <span className={v.height && v.height > 1 ? "tag u" : ""}>
                      {v.height ? heightText(v.height) : "—"}
                    </span>,
                    num(r.close),
                    <Change value={r.change_pct} />,
                    r.first_limit_time || "—",
                    compactQuantity(r.amount),
                    <SourceReason item={v} />,
                    labels.length ? (
                      <div className="ladder-chips">
                        {labels.map((t) => (
                          <span className="tag" key={t.key} title={t.detail}>
                            {t.label}
                          </span>
                        ))}
                      </div>
                    ) : (
                      "—"
                    ),
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        a.inspect(r, createStockNavigation(rows, context))
                      }
                    >
                      查看证据
                    </button>,
                  ];
                }}
              />
              <div className="footnote">
                高亮词来自涨停记录原文。归类仅反映同日样本，不能据此确定上涨原因。
              </div>
            </>
          ) : (
            <div className="empty">
              <h3>{query ? "没有匹配的方向或股票" : "暂无方向名单"}</h3>
              {query ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => search("")}
                >
                  清除搜索
                </button>
              ) : (
                <button
                  className="btn small"
                  type="button"
                  onClick={() =>
                    changeRange(range === "related" ? "primary" : "related")
                  }
                >
                  切换分组口径
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      <Fold title="归类依据" meta={"已核样本 " + plan.total + " 只"}>
        <div className="pad stack">
          <p>
            重点方向 {plan.groups.length} 个，来源信息不完整{" "}
            {plan.sourceGapCount} 条，缺原因 {plan.missingReasonCount}{" "}
            条。高标按同日核验的连板高度显示，不代表带动关系。
          </p>
          <p className="sub">{data.system_mainlines?.notice}</p>
        </div>
      </Fold>
      {samples && (
        <LadderSamples
          date={date}
          name={samples.name}
          scope={JSON.stringify([date, data.snapshot_id, range, samples.key])}
          rows={samples.items.map((item) => ({
            ...item.stock,
            board_count: item.height,
            manual_override: item.evidence.manual_override,
          }))}
          related={range === "related"}
          complete={
            data.main_coverage?.complete === true && !plan.sourceGapCount
          }
          onStock={onStock}
          close={() => openSamples(null)}
        />
      )}
    </>
  );
}
