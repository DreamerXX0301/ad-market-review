import { useState } from "react";
import { ArrowRight, Pencil, RefreshCw } from "lucide-react";
import { Empty, ErrorBox, Loading, Modal } from "../../components/UI";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import type { Row } from "../../lib/api";
import {
  buildDailyMainlineDisplay,
  placementLabel,
  placementTime,
} from "./dailyMainlinePresentation";
import type {
  MainlineDirection,
  MainlineSourceItem,
  SystemMainlines,
} from "./dailyMainlinePresentation";
import BoardTags from "./BoardTags";
import TopicAdjustmentDialog from "./TopicAdjustmentDialog";
import { ladderSearch } from "./ladderPresentation";
import type { LadderSearchNames } from "./ladderPresentation";
import "./DailyMainlines.css";

function OriginalReason({ text }: { text: string }) {
  if (!text.trim())
    return <p className="daily-mainline-reason muted">来源暂未提供明确原因</p>;
  return (
    <div className="daily-mainline-reason">
      <p>{text.length > 80 ? `${text.slice(0, 80)}…` : text}</p>
      {text.length > 80 && (
        <details>
          <summary>查看原始原因</summary>
          <p>{text}</p>
        </details>
      )}
    </div>
  );
}
function SourceItem({
  item,
  date,
  snapshotId,
  onStock,
  onEdit,
  badges = false,
  tagLabel,
}: {
  item: MainlineSourceItem;
  date: string;
  snapshotId: unknown;
  onStock: (id: string) => void;
  onEdit?: (id: string) => void;
  badges?: boolean;
  tagLabel?: "命中标签" | "来源标签";
}) {
  return (
    <li className="daily-mainline-source-item">
      <div className="daily-mainline-source-heading">
        <button
          className="daily-mainline-stock-name"
          onClick={() => onStock(item.stock.instrument_id)}
        >
          {item.stock.name || item.stock.instrument_id}
        </button>
        {item.height != null && (
          <span className="daily-mainline-known-height">{item.height}板</span>
        )}
        {item.evidence.manual_override && (
          <span
            className="muted"
            title={placementTime(item.evidence.manual_override)}
          >
            {placementLabel(item.evidence.manual_override)}
          </span>
        )}
        {onEdit && (
          <button
            type="button"
            className="topic-adjustment-edit"
            title="调整归类"
            aria-label={`调整${item.stock.name || item.stock.instrument_id}的归类`}
            onClick={() => onEdit(item.stock.instrument_id)}
          >
            <Pencil size={13} />
          </button>
        )}
      </div>
      {badges && (
        <BoardTags
          row={item.stock}
          date={date}
          snapshotId={snapshotId}
          height={false}
          volume={false}
        />
      )}
      {tagLabel && item.evidence.matched_tags.length > 0 && (
        <p className="daily-mainline-matched-tags">
          {tagLabel} · {item.evidence.matched_tags.join("、")}
        </p>
      )}
      <OriginalReason text={item.sourceReason} />
    </li>
  );
}
const matches = (
  item: MainlineSourceItem,
  search: ReturnType<typeof ladderSearch>,
  typo = false,
) =>
  search.label(item.stock.name, typo) ||
  [item.stock.code, item.stock.instrument_id, item.sourceReason].some(
    search.contains,
  );
function visibleItems(
  group: MainlineDirection,
  search: ReturnType<typeof ladderSearch>,
  typo: boolean,
) {
  return !search.term || search.label(group.name, typo)
    ? group.items
    : group.items.filter((item) => matches(item, search, typo));
}

export default function DailyMainlines({
  date,
  rows,
  query = "",
  searchNames,
  adjustmentsEnabled = true,
  snapshotId,
  systemFocus,
  loading = false,
  error = "",
  onReload,
  onStock,
  onBrowseView,
}: {
  date: string;
  rows: Row[];
  query?: string;
  searchNames?: LadderSearchNames;
  adjustmentsEnabled?: boolean;
  snapshotId?: unknown;
  systemFocus?: SystemMainlines;
  loading?: boolean;
  error?: string;
  onReload?: () => void;
  onStock: (id: string, navigation: StockNavigation) => void;
  onBrowseView?: (view: "height" | "theme") => void;
}) {
  const plan = buildDailyMainlineDisplay(date, rows, systemFocus, snapshotId);
  const [adjustment, setAdjustment] = useState<{
    date: string;
    stockId?: string;
  } | null>(null);
  function openAdjustment(stockId?: string) {
    setAdjustment({ date, stockId });
  }
  const matcher = ladderSearch(query, searchNames);
  const search = matcher.term;
  const directions = new Map<
    string,
    MainlineDirection & { focus: boolean; related: boolean }
  >();
  for (const group of plan.groups)
    directions.set(group.key, { ...group, focus: true, related: false });
  for (const group of plan.otherGroups)
    if (group.kind === "direction")
      directions.set(group.key, { ...group, focus: false, related: false });
  for (const group of plan.relatedGroups) {
    const primary = directions.get(group.key);
    const relatedIds = new Set(
      group.items.map((item) => item.stock.instrument_id),
    );
    const manual =
      primary?.items.filter(
        (item) =>
          item.evidence.manual_override &&
          !relatedIds.has(item.stock.instrument_id),
      ) ?? [];
    if (primary) {
      if (
        group.name !== primary.name ||
        group.count <= primary.count - manual.length ||
        !primary.items.every(
          (item) =>
            item.evidence.manual_override ||
            relatedIds.has(item.stock.instrument_id),
        )
      )
        continue;
    }
    const maxHeight = Math.max(
      group.maxKnownHeight ?? 0,
      primary?.maxKnownHeight ?? 0,
    );
    directions.set(group.key, {
      ...group,
      items: [...group.items, ...manual],
      count: group.count + manual.length,
      manualCount: group.manualCount + manual.length,
      maxKnownHeight: maxHeight || null,
      focus: primary?.focus ?? false,
      related: true,
    });
  }
  const sortedDirections = [...directions.values()].sort(
    (a, b) =>
      b.count - a.count || (b.maxKnownHeight ?? 0) - (a.maxKnownHeight ?? 0),
  );
  const maxDirectionCount = sortedDirections[0]?.count ?? 1;
  const typo =
    !!search &&
    ![...sortedDirections, ...plan.otherGroups].some(
      (group) =>
        matcher.label(group.name) ||
        group.items.some((item) => matches(item, matcher)),
    ) &&
    !plan.individualCues.some((item) => matches(item, matcher));
  const visibleDirections = sortedDirections
    .map((group) => ({ ...group, visible: visibleItems(group, matcher, typo) }))
    .filter((group) => group.visible.length);
  const [selection, setSelection] = useState<{
    date: string;
    search: string;
    key: string;
  } | null>(null);
  const [sample, openSample] = useState<{
    date: string;
    snapshotId: unknown;
    key: string;
  } | null>(null);
  const samples =
    sample?.date === date && sample.snapshotId === snapshotId
      ? directions.get(sample.key)
      : null;
  const selected =
    (selection?.date === date && selection.search === search
      ? visibleDirections.find((group) => group.key === selection.key)
      : undefined) ||
    (search
      ? visibleDirections.find((group) => matcher.label(group.name, typo))
      : undefined) ||
    visibleDirections[0];
  const selectedItems = selected
    ? [...selected.visible].sort((a, b) => (b.height || 0) - (a.height || 0))
    : [];
  const selectedTagLabel = selected?.related ? "命中标签" : undefined;
  const events = plan.otherGroups
    .filter((group) => group.kind === "catalyst")
    .map((group) => ({ ...group, visible: visibleItems(group, matcher, typo) }))
    .filter((group) => group.visible.length);
  const directionStockIds = new Set(
    sortedDirections.flatMap((group) =>
      group.items.map((item) => item.stock.instrument_id),
    ),
  );
  const individualCues = plan.individualCues.filter(
    (item) => !directionStockIds.has(item.stock.instrument_id),
  );
  const individuals = search
    ? individualCues.filter((item) => matches(item, matcher, typo))
    : individualCues;
  function openFromGroup(id: string, key: string, name: string, stocks: Row[]) {
    onStock(
      id,
      createStockNavigation(stocks, {
        source: "market",
        asOf: date,
        scopeKey: JSON.stringify(["mainlines", date, snapshotId, key, search]),
        label: `当日主线 · ${name}`,
      }),
    );
  }
  const openHigh = (id: string) =>
    openFromGroup(id, "high", "高标观察", plan.globalHigh.stocks);
  const openMembers =
    (key: string, name: string, members: MainlineSourceItem[]) =>
    (id: string) =>
      openFromGroup(
        id,
        key,
        name,
        members.map((member) => member.stock),
      );
  const openSelected =
    selected &&
    openMembers(`direction:${selected.key}`, selected.name, selectedItems);
  const openIndividual = openMembers(
    "individual",
    "未形成共同方向",
    individuals,
  );
  const item = (
    value: MainlineSourceItem,
    openStock: (id: string) => void,
    badges = false,
    tagLabel?: "命中标签" | "来源标签",
  ) => (
    <SourceItem
      key={value.stock.instrument_id}
      item={value}
      date={date}
      snapshotId={snapshotId}
      onStock={openStock}
      onEdit={date && adjustmentsEnabled ? openAdjustment : undefined}
      badges={badges}
      tagLabel={tagLabel}
    />
  );
  return (
    <section className="daily-mainlines">
      <header className="daily-mainline-heading">
        <div>
          <h2>当日主线</h2>
          <p>{date} · 依据当日已发布来源及手工调整</p>
        </div>
        <div className="daily-mainline-navigation">
          {date && adjustmentsEnabled && (
            <button
              type="button"
              className="btn small"
              onClick={() => openAdjustment()}
            >
              <Pencil size={13} />
              手工调整归类
            </button>
          )}
          {onReload && (
            <button className="btn small" onClick={onReload}>
              <RefreshCw size={13} />
              刷新
            </button>
          )}
        </div>
      </header>
      <div className="daily-mainline-scope">
        <p>在左侧选方向查看样本和原文。完整高度结构可在连板梯队查看。</p>
        {onBrowseView && (
          <div className="daily-mainline-navigation">
            <button
              className="btn small"
              onClick={() => onBrowseView("height")}
            >
              连板梯队
              <ArrowRight size={13} />
            </button>
            <button className="btn small" onClick={() => onBrowseView("theme")}>
              概念关联
              <ArrowRight size={13} />
            </button>
          </div>
        )}
      </div>
      {error && <ErrorBox message={error} retry={onReload} />}
      {loading ? (
        <Loading />
      ) : (
        <>
          <section
            className="daily-mainline-global-high"
            aria-label="全部确认样本的已核验最高板高"
          >
            <header>
              <h3>高标观察</h3>
              <span>
                {plan.globalHigh.height == null
                  ? "当前板高信息不足"
                  : `已核验最高 ${plan.globalHigh.height}板`}
              </span>
            </header>
            {plan.globalHigh.stocks.length > 0 && (
              <>
                <ul>
                  {plan.globalHigh.stocks.slice(0, 4).map((stock) => (
                    <li key={stock.instrument_id}>
                      <button
                        className="daily-mainline-stock-name"
                        onClick={() => openHigh(stock.instrument_id)}
                      >
                        {stock.name || stock.instrument_id}
                      </button>
                      <BoardTags
                        row={stock}
                        date={date}
                        snapshotId={snapshotId}
                        height={false}
                        volume={false}
                      />
                      <OriginalReason
                        text={
                          typeof stock.reason === "string" ? stock.reason : ""
                        }
                      />
                    </li>
                  ))}
                </ul>
                {plan.globalHigh.stocks.length > 4 && (
                  <details>
                    <summary>
                      展开其余 {plan.globalHigh.stocks.length - 4} 只同高度样本
                    </summary>
                    <div className="daily-mainline-high-names">
                      {plan.globalHigh.stocks.slice(4).map((stock) => (
                        <button
                          key={stock.instrument_id}
                          className="daily-mainline-stock-name"
                          onClick={() => openHigh(stock.instrument_id)}
                        >
                          {stock.name || stock.instrument_id}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
            <p className="daily-mainline-caption">
              按全部同日确认样本观察，不受下方重点方向范围影响，不等同于龙头判断。
            </p>
          </section>
          {!plan.available ? (
            <Empty
              title="来源暂不可用"
              description="当日归类资料尚未就绪或与当前行情不一致，请刷新后查看。"
            />
          ) : (
            <>
              <div className="daily-mainline-summary">
                <span>
                  确认样本 <b>{plan.total}</b> 只
                </span>
                <span>
                  重点方向 <b>{plan.groups.length}</b> 个
                </span>
                <span>
                  有来源原因 <b>{plan.sourceReasonCount}</b> 只
                </span>
              </div>
              {visibleDirections.length > 0 && (
                <div className="daily-mainline-focus-groups daily-mainline-comparison">
                  <div
                    className="daily-mainline-direction-list"
                    aria-label="主线方向对比"
                  >
                    <div className="daily-mainline-direction-head">
                      <span>方向 / 涨停样本</span>
                      <span>首板</span>
                      <span>2板</span>
                      <span>3板+</span>
                      <span>待核验</span>
                    </div>
                    {visibleDirections.map((group) => (
                      <div
                        key={group.key}
                        className={`daily-mainline-direction-row${selected?.key === group.key ? " is-selected" : ""}`}
                      >
                        <span>
                          <button
                            type="button"
                            className="daily-mainline-name"
                            aria-haspopup="dialog"
                            onClick={() =>
                              openSample({ date, snapshotId, key: group.key })
                            }
                          >
                            <strong>{group.name}</strong>
                          </button>
                          <button
                            type="button"
                            className="daily-mainline-filter"
                            aria-pressed={selected?.key === group.key}
                            aria-label={"筛选" + group.name + "涨停股"}
                            onClick={() =>
                              setSelection({ date, search, key: group.key })
                            }
                          >
                            <small>
                              {group.count} 只{group.focus ? " · 重点" : ""}
                              {group.related ? " · 来源关联" : ""}
                              {!!group.manualCount &&
                                ` · 手工 ${group.manualCount} 只`}
                              {search && group.visible.length !== group.count
                                ? ` · 匹配 ${group.visible.length}`
                                : ""}
                            </small>
                          </button>
                          <i
                            style={{
                              width: `${(100 * group.count) / maxDirectionCount}%`,
                            }}
                          />
                        </span>
                        <b>
                          {
                            group.items.filter((item) => item.height === 1)
                              .length
                          }
                        </b>
                        <b>
                          {
                            group.items.filter((item) => item.height === 2)
                              .length
                          }
                        </b>
                        <b>
                          {
                            group.items.filter(
                              (item) => item.height != null && item.height >= 3,
                            ).length
                          }
                        </b>
                        <b>
                          {
                            group.items.filter((item) => item.height == null)
                              .length
                          }
                        </b>
                      </div>
                    ))}
                    <p className="daily-mainline-caption">
                      {plan.relatedGroups.length
                        ? "方向按样本数排序。同一只股票可关联多个方向。搜索只筛选名单。"
                        : "方向按样本数排序。搜索只筛选名单。"}
                    </p>
                  </div>
                  {selected && openSelected && (
                    <section
                      className="daily-mainline-focus"
                      key={`${date}:${selected.key}`}
                    >
                      <header>
                        <h3>{selected.name}</h3>
                        <span>
                          {selected.count} 只
                          {selected.related ? " · 来源关联" : ""}
                          {!!selected.manualCount &&
                            ` · 手工 ${selected.manualCount} 只`}
                          {search && selected.visible.length !== selected.count
                            ? ` · 匹配 ${selected.visible.length} 只`
                            : ""}
                        </span>
                      </header>
                      <div className="daily-mainline-focus-body">
                        <p className="daily-mainline-group-height">
                          {selected.maxKnownHeight == null
                            ? "板高信息不足"
                            : `本方向已核验最高 ${selected.maxKnownHeight}板`}
                        </p>
                        <ul className="daily-mainline-representatives">
                          {selectedItems
                            .slice(0, 2)
                            .map((value) =>
                              item(value, openSelected, true, selectedTagLabel),
                            )}
                        </ul>
                        {selectedItems.length > 2 && (
                          <details className="daily-mainline-more-members" open>
                            <summary>
                              展开其余 {selectedItems.length - 2} 只
                            </summary>
                            <ul className="daily-mainline-source-list">
                              {selectedItems
                                .slice(2)
                                .map((value) =>
                                  item(
                                    value,
                                    openSelected,
                                    false,
                                    selectedTagLabel,
                                  ),
                                )}
                            </ul>
                          </details>
                        )}
                      </div>
                    </section>
                  )}
                </div>
              )}
              {!plan.groups.length && !search && (
                <p className="daily-mainline-caption">
                  当日来源尚未形成集中的重点方向，可查看其他方向与个股线索。
                </p>
              )}
              {events.length > 0 && (
                <section className="daily-mainline-other">
                  <header>
                    <h3>事件线索</h3>
                    <span>按来源归类</span>
                  </header>
                  <div className="daily-mainline-other-grid">
                    {events.map((group) => (
                      <details key={group.key} open>
                        <summary>
                          <strong>{group.name}</strong>
                          <span>
                            {group.count} 只
                            {search && group.visible.length !== group.count
                              ? ` · 匹配 ${group.visible.length} 只`
                              : ""}
                          </span>
                        </summary>
                        <ul className="daily-mainline-source-list">
                          {group.visible.map((value) =>
                            item(
                              value,
                              openMembers(
                                `event:${group.key}`,
                                group.name,
                                group.visible,
                              ),
                            ),
                          )}
                        </ul>
                      </details>
                    ))}
                  </div>
                </section>
              )}
              {individuals.length > 0 && (
                <section className="daily-mainline-individual">
                  <header>
                    <h3>未形成共同方向</h3>
                    <span>
                      {individualCues.length} 只
                      {search ? ` · 匹配 ${individuals.length} 只` : ""}
                    </span>
                  </header>
                  <p className="daily-mainline-caption">
                    保留个股来源标签和原文。
                  </p>
                  <ul className="daily-mainline-source-list">
                    {individuals
                      .slice(0, 5)
                      .map((value) =>
                        item(value, openIndividual, false, "来源标签"),
                      )}
                  </ul>
                  {individuals.length > 5 && (
                    <details className="daily-mainline-more-cues" open>
                      <summary>展开其余 {individuals.length - 5} 只</summary>
                      <ul className="daily-mainline-source-list">
                        {individuals
                          .slice(5)
                          .map((value) =>
                            item(value, openIndividual, false, "来源标签"),
                          )}
                      </ul>
                    </details>
                  )}
                </section>
              )}
              {search &&
                !visibleDirections.length &&
                !events.length &&
                !individuals.length && (
                  <Empty
                    title="没有匹配的来源线索"
                    description="可尝试股票名称、代码、方向、拼音或首字母。上方统计仍为当日完整返回样本。"
                  />
                )}
              {plan.classifiedCount > plan.sourceReasonCount && (
                <p className="daily-mainline-missing">
                  {plan.classifiedCount - plan.sourceReasonCount}{" "}
                  只来源暂未提供明确原因。
                </p>
              )}
              {plan.sourceGapCount > 0 && (
                <p className="daily-mainline-caption">
                  另有 {plan.sourceGapCount} 条样本来源信息不完整，未纳入归类。
                </p>
              )}
              <p className="daily-mainline-caption">
                归类以当日留存来源为基础，手工调整单独标注。覆盖范围为已核验样本，个股原始原因按来源保留。
              </p>
            </>
          )}
        </>
      )}
      {samples && (
        <Modal
          title={samples.name + " · " + date + " 收盘涨停"}
          onClose={() => openSample(null)}
          escapeUnderStock
        >
          <div className="modal-body">
            <p>
              {samples.related ? "含次要标签" : "主归类"} · 已核 {samples.count}{" "}
              只，仅为本地涨停样本，不能据此认定板块成分。
            </p>
            <ul className="daily-mainline-source-list">
              {samples.items.map((value) => (
                <SourceItem
                  key={value.stock.instrument_id}
                  item={value}
                  date={date}
                  snapshotId={snapshotId}
                  onStock={openMembers(
                    samples.key,
                    samples.name,
                    samples.items,
                  )}
                />
              ))}
            </ul>
          </div>
        </Modal>
      )}
      {adjustmentsEnabled && adjustment?.date === date && (
        <TopicAdjustmentDialog
          date={date}
          initialStock={adjustment.stockId}
          onClose={() => setAdjustment(null)}
        />
      )}
    </section>
  );
}
