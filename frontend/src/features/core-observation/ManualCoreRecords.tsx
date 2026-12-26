import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Pencil,
  Trash2,
} from "lucide-react";
import SealedBoardBadge from "../../components/SealedBoardBadge";
import { num, percent } from "../../lib/format";
import {
  groupFirstPositive,
  knownNumber,
  manualStatus,
  sessionCadence,
  manualEvidenceTime,
  manualTime,
  memberInGroup,
} from "./coreManualApi";
import type {
  ManualCoverage,
  ManualGroup,
  ManualGroupSelection,
  ManualItem,
  ManualMember,
  ManualObservedLevels,
  ManualQuote,
  ManualSession,
} from "./coreManualApi";
import type { PoolEditor } from "./ManualCoreDialogs";
import { GroupReading, IntradayPaths } from "./ManualSessionReading";
import {
  CloseLabel,
  ReadingLegend,
  ReadingMark,
  SignedReadingText,
  closeLevelTone,
  signedTone,
} from "./ManualReadingMarks";

export function ManualState({
  title,
  reason,
  children,
}: {
  title: string;
  reason?: string | null;
  children?: React.ReactNode;
}) {
  return (
    <div className="manual-core-state">
      <strong>{title}</strong>
      {reason && <p>{reason}</p>}
      {children}
    </div>
  );
}

export function ManualCoverageLine({
  coverage,
}: {
  coverage?: ManualCoverage | null;
}) {
  if (!coverage) return <>报价覆盖待核验</>;
  return (
    <>
      报价 {coverage.observed}/{coverage.expected ?? "待核"}
    </>
  );
}

function QuoteChange({ value }: { value?: number | null }) {
  const kind = !knownNumber(value)
    ? "unknown"
    : value > 0
      ? "up"
      : value < 0
        ? "down"
        : "flat";
  return (
    <span className="manual-core-quote" data-kind={kind}>
      {kind === "unknown" ? "待核" : percent(value)}
    </span>
  );
}

function sealedIntradayBoard(board: ManualQuote["intraday_board"]) {
  return board?.state === "sealed" || board?.state === "resealed"
    ? board
    : null;
}

function memberLabels(member: ManualMember, names: Map<string, string>) {
  return member.group_ids
    .map((id) => names.get(id))
    .filter(Boolean)
    .join("、");
}

type StockAction = (id: string, origin: string) => void;

import { ArchivePick } from "./pulse/Hub";
import { MemberLink, type useConnections } from "./pulse/ManualLinks";
export function ManualMembers({
  links,
  members,
  market,
  groups,
  chartDate,
  onChart,
  onEdit,
  onStart,
}: {
  links?: ReturnType<typeof useConnections>;
  members: ManualMember[];
  market?: ManualItem[];
  groups: ManualGroup[];
  chartDate: string | null;
  onChart: StockAction;
  onEdit?: (editor: PoolEditor) => void;
  onStart?: () => void;
}) {
  const quotes = new Map(market?.map((row) => [row.instrument_id, row]));
  const names = new Map(groups.map((group) => [group.id, group.name]));
  if (!members.length)
    return (
      <ManualState
        title="这个分组暂无股票"
        reason={
          onStart
            ? "搜索本地 A 股，添加时可同时选择多个分组。"
            : "所选日期与分组没有成员记录。"
        }
      >
        {onStart && (
          <button type="button" className="btn primary" onClick={onStart}>
            搜索添加
          </button>
        )}
      </ManualState>
    );
  return (
    <div className="manual-core-members">
      <GroupReading
        title="观察名单收盘表现"
        expected={members.length}
        quotes={members.map((member) => ({
          name: member.name,
          change_pct: quotes.get(member.instrument_id)?.close?.change_pct,
        }))}
      />
      <div
        className="manual-core-member-grid manual-core-list-labels"
        aria-hidden="true"
      >
        <span>股票</span>
        <span className="manual-core-member-groups">所属分组</span>
        <span>走势与最近报价</span>
        <span>首见档</span>
        <span>操作</span>
      </div>
      <ul aria-label="分组股票">
        {members.map((member) => {
          const quote = quotes.get(member.instrument_id);
          const official = quote?.close_observation?.state === "official";
          const conclusion = official
            ? quote.close_observation?.label
            : quote?.session_reading?.latest?.label;
          const observation = manualTime(quote?.sampled_at);
          const quoteBoard = sealedIntradayBoard(quote?.quote_board);
          const board = sealedIntradayBoard(quote?.intraday_board);
          const first = manualTime(quote?.first_positive_slot);
          const origin = `manual-member-chart-${member.instrument_id}`;
          return (
            <li key={member.instrument_id}>
              <div className="manual-core-member-grid">
                <div className="manual-core-stock">
                  <strong>{member.name}</strong>
                  <small>{member.instrument_id}</small>
                  {links && (
                    <MemberLink links={links} id={member.instrument_id} />
                  )}
                </div>
                <span className="manual-core-member-groups">
                  {memberLabels(member, names) || "未分组"}
                  {!onEdit && links && <ArchivePick member={member} />}
                </span>
                <div className="manual-core-stock-metric">
                  {conclusion && (
                    <strong className="core-reading-member-label">
                      {official && quote?.close_observation ? (
                        <CloseLabel observation={quote.close_observation} />
                      ) : (
                        <ReadingMark
                          tone={quote?.session_reading?.latest?.tone}
                        >
                          末档 · {conclusion}
                        </ReadingMark>
                      )}
                    </strong>
                  )}
                  <span className="manual-core-quote-line">
                    <QuoteChange
                      value={
                        official ? quote.close?.change_pct : quote?.change_pct
                      }
                    />
                    {quoteBoard && !official && (
                      <SealedBoardBadge count={quoteBoard.board_count} />
                    )}
                  </span>
                  {official ? (
                    <small>正式收盘 · {num(quote.close?.price)} 元</small>
                  ) : (
                    observation && (
                      <small>
                        {observation}
                        {quote?.clock_quality === "batch_time_only" && " 批次"}
                      </small>
                    )
                  )}
                  {board && board.source_id !== quoteBoard?.source_id && (
                    <span
                      className="manual-core-board-observation"
                      title={`板况 ${manualEvidenceTime(board.observed_at) || "时点待核"} · 来源 ${board.source_id}`}
                    >
                      <small>
                        盘口 {manualTime(board.observed_at) || "时点待核"}
                      </small>
                      <SealedBoardBadge count={board.board_count} />
                    </span>
                  )}
                </div>
                <span
                  className={`manual-core-first${first ? "" : " manual-core-warn"}`}
                  title={
                    first
                      ? "第一次留档见涨的时段"
                      : "当日尚无可核实的正涨幅留档"
                  }
                >
                  {first || "—"}
                </span>
                <div className="manual-core-row-actions">
                  <button
                    type="button"
                    id={origin}
                    aria-label={`查看${member.name}日K`}
                    disabled={!chartDate}
                    onClick={() => onChart(member.instrument_id, origin)}
                  >
                    日K
                  </button>
                  {onEdit && (
                    <details className="manual-core-member-menu">
                      <summary
                        aria-label={`管理${member.name}`}
                        title="管理成员"
                      >
                        <Ellipsis size={17} />
                      </summary>
                      <div>
                        <button
                          type="button"
                          onClick={() =>
                            onEdit({ kind: "membership", item: member })
                          }
                        >
                          <Pencil size={13} />
                          调整分组
                        </button>
                        <button
                          type="button"
                          className="manual-core-danger"
                          onClick={() =>
                            onEdit({ kind: "remove", item: member })
                          }
                        >
                          <Trash2 size={13} />
                          移出池
                        </button>
                      </div>
                    </details>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function observedLevelReading(
  observation: ManualObservedLevels,
  point: "本档" | "收盘",
  reportMissing = true,
) {
  const { support, resistance } = observation;
  const bounds =
    support && resistance
      ? `${num(support.price)}–${num(resistance.price)} 元`
      : null;
  const held =
    observation.range_held && bounds
      ? `正式日高和日低均在开盘前冻结的支撑与压力区间内（${bounds}）`
      : null;
  if (
    observation.within_levels &&
    support?.state === "above" &&
    resistance?.state === "below"
  )
    return [
      observation.oscillation_start_slot
        ? `近三档区间震荡（自 ${manualTime(observation.oscillation_start_slot)} 档，区间 ${bounds}）`
        : held || `${point}在支撑与压力之间（${bounds}）`,
    ];
  const labels = {
    broken: `${point}失守支撑`,
    recovered: `${point}收回支撑`,
    bounced: `触及支撑后回升，${point}在支撑上方`,
    breakout: `${point}上破压力`,
    failed_breakout: `盘中曾在压力上方，${point}回到压力下方`,
    rejected: `触及压力后回落，${point}在压力下方`,
  };
  const levels = (["support", "resistance"] as const).map((kind) => {
    const level = observation[kind];
    const name = kind === "support" ? "支撑" : "压力";
    if (!level) return reportMissing ? `缺少冻结${name}线` : null;
    const descriptions = {
      ...labels,
      above: `${point}在${name}上方`,
      below: `${point}在${name}下方`,
      at: `${point}触及${name}`,
      unknown: `${name}价位比较待核`,
    };
    const witness =
      level.evidence_basis === "official_high"
        ? "正式日高"
        : level.evidence_basis === "official_low"
          ? "正式日低"
          : `${manualTime(level.evidence_slot) || "较早"}档`;
    const evidence = knownNumber(level.evidence_price)
      ? `，${witness} ${num(level.evidence_price)} 元`
      : "";
    return `${descriptions[level.state]}（${num(level.price)} 元${evidence}）`;
  });
  return held ? [held, ...levels] : levels;
}

function intradayReading(quote: ManualQuote) {
  const observation = quote.observation;
  if (!observation || !knownNumber(quote.price)) return "";
  if (observation.detail) return observation.detail;
  const previous = manualTime(observation.previous_slot);
  const directions = { rising: "走强", falling: "走弱", flat: "持平" };
  const parts = [
    observation.direction !== "unknown" && previous
      ? `较 ${previous} 档${directions[observation.direction]}`
      : "相邻档走势待核",
    ...observedLevelReading(observation, "本档"),
  ];
  return `${parts.join("。")}。`;
}

function closingReading(item: ManualItem) {
  const observation = item.close_observation;
  if (!observation) return "";
  if (observation.state === "pending") {
    return knownNumber(observation.last_sample_price)
      ? `正式收盘待核。末次留档 ${manualTime(observation.last_sample_slot)} 报 ${num(observation.last_sample_price)} 元。`
      : "正式收盘及盘中走势待核。";
  }
  const { open, high, low, open_to_close_pct: move } = observation;
  const close = item.close?.price;
  const closing = `收盘 ${num(close)} 元`;
  const movement =
    knownNumber(open) &&
    knownNumber(high) &&
    knownNumber(low) &&
    knownNumber(move)
      ? `开盘 ${num(open)} 元，日高 ${num(high)} 元，日低 ${num(low)} 元，${closing}，${move === 0 ? "开收持平" : `较开盘${move > 0 ? "上涨" : "下跌"} ${num(Math.abs(move))}%`}`
      : `${closing}，开盘及日内区间待核`;
  const range =
    knownNumber(close) && knownNumber(high) && knownNumber(low) && high > low
      ? close === high
        ? "收在日高"
        : close === low
          ? "收在日低"
          : `收盘较日高回落 ${num((1 - close / high) * 100)}%`
      : null;
  const manualLevels = observedLevelReading(
    observation,
    "收盘",
    !observation.level_references?.length,
  );
  return `${[movement, range, ...manualLevels].filter(Boolean).join("。")}。`;
}

function ArchiveSlot({
  initialOpen,
  summary,
  children,
}: {
  initialOpen: boolean;
  summary: React.ReactNode;
  children: () => React.ReactNode;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <details
      className="manual-core-archive"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{summary}</summary>
      {open && children()}
    </details>
  );
}

export function ManualIntraday({
  session,
  group,
}: {
  session: ManualSession;
  group: ManualGroupSelection;
}) {
  const slots = [...(session.slots || [])].sort((a, b) =>
    manualTime(a.slot).localeCompare(manualTime(b.slot)),
  );
  const first = new Map<string, ManualItem[]>();
  const firstInGroup = groupFirstPositive(session, group);
  session.items.forEach((member) => {
    const slot = firstInGroup.get(member.instrument_id);
    if (slot) first.set(slot, [...(first.get(slot) || []), member]);
  });
  const firstBuckets = [...first].sort(([a], [b]) => a.localeCompare(b));
  const due = slots.filter(
    (entry) =>
      !["pending", "closed", "disabled", "empty_pool"].includes(entry.status),
  );
  const other = slots.filter((entry) => !due.includes(entry));
  const latestObserved = [...due]
    .reverse()
    .find(
      (entry) =>
        (entry.status === "succeeded" || entry.status === "partial") &&
        entry.items.some(
          (item) => memberInGroup(item, group) && knownNumber(item.price),
        ),
    );
  const latestFirst = latestObserved
    ? [latestObserved, ...due.filter((entry) => entry !== latestObserved)]
    : due;
  const sampleGroup =
    latestObserved?.items.filter((row) => memberInGroup(row, group)) || [];
  const groupMembers = session.items.filter((row) => memberInGroup(row, group));
  function renderSlots(entries: typeof slots) {
    return entries.map((archive) => {
      const stockRows = (archive.items || []).filter((item) =>
        memberInGroup(item, group),
      );
      const available = stockRows.filter(
        (item) => item.state === "observed" || knownNumber(item.change_pct),
      ).length;
      const slotCoverage =
        group.kind === "all"
          ? archive.coverage
          : { observed: available, expected: stockRows.length };
      return (
        <ArchiveSlot
          key={`${session.date}/${group.kind}/${group.kind === "group" ? group.id : ""}/${archive.slot}/${archive === latestObserved}`}
          initialOpen={archive === latestObserved}
          summary={
            <>
              <time>{manualTime(archive.slot) || archive.slot}</time>
              <span className="manual-core-archive-status">
                {archive.status === "closed"
                  ? "休市"
                  : manualStatus(archive.status)}
              </span>
              {stockRows.length || group.kind === "all" ? (
                <span>
                  <ManualCoverageLine coverage={slotCoverage} />
                </span>
              ) : (
                <span className="manual-core-warn">本组无档</span>
              )}
              <ChevronDown aria-hidden="true" size={15} />
            </>
          }
        >
          {() => (
            <div className="manual-core-archive-body">
              {archive.observed_at && (
                <p>
                  记录时点 {manualEvidenceTime(archive.observed_at) || "待核验"}
                </p>
              )}
              {archive.reason && (
                <p className="manual-core-warn">{archive.reason}</p>
              )}
              {!stockRows.length ? (
                <p>这个分组在该时段暂无股票报价档案。</p>
              ) : (
                <ul className="manual-core-archive-stocks">
                  {stockRows.map((item) => {
                    const board = sealedIntradayBoard(item.intraday_board);
                    const reading = intradayReading(item);
                    return (
                      <li key={item.instrument_id}>
                        <div className="manual-core-stock">
                          <strong>{item.name}</strong>
                          <small>{item.instrument_id}</small>
                          {item.reason && <small>{item.reason}</small>}
                        </div>
                        <span className="manual-core-quote-line">
                          <QuoteChange value={item.change_pct} />
                          {board && (
                            <SealedBoardBadge count={board.board_count} />
                          )}
                        </span>
                        <small>
                          {manualEvidenceTime(item.sampled_at) || "时点待核"}
                          {item.clock_quality === "batch_time_only" && " 批次"}
                          {knownNumber(item.price) &&
                            ` · ${num(item.price)} 元`}
                        </small>
                        {item.source_sha256 && (
                          <small
                            className="manual-core-source"
                            title={item.source_sha256}
                          >
                            来源指纹 {item.source_sha256.slice(0, 12)}…
                          </small>
                        )}
                        {item.observation?.label && (
                          <strong className="manual-core-slot-verdict">
                            <ReadingMark tone={item.observation.tone}>
                              {item.observation.label}
                            </ReadingMark>
                          </strong>
                        )}
                        {reading && (
                          <p className="manual-core-stock-reading">
                            <SignedReadingText text={reading} />
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </ArchiveSlot>
      );
    });
  }
  return (
    <div className="manual-core-reading">
      <ReadingLegend />
      {latestObserved && (
        <GroupReading
          title={`${manualTime(latestObserved.slot)} 档组内强弱`}
          quotes={sampleGroup}
          expected={sampleGroup.length}
        />
      )}
      <IntradayPaths members={groupMembers} />
      <div className="manual-core-first-block">
        <h3>上涨首见档</h3>
        <p>
          按留档首次见到正涨幅的时段排列，同档并列。档间及缺档时的先后未知。
        </p>
        {firstBuckets.length ? (
          <ol className="manual-core-timeline" aria-label="上涨首见档">
            {firstBuckets.map(([slot, stocks]) => (
              <li key={slot}>
                <time>{slot}</time>
                <span>
                  {stocks.map((item) => item.name).join("、")}
                  {stocks.length > 1 && <small> · 同档</small>}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="manual-core-warn">暂无可核验的上涨首见档。</p>
        )}
      </div>
      {!due.length && (
        <ManualState title="暂无盘中档案" reason={session.reason} />
      )}
      {!!due.length && (
        <details className="core-reading-raw">
          <summary>
            <ChevronRight size={14} />
            {sessionCadence(session.slots).replace(" ", "")}原档 · {due.length}{" "}
            档有采集状态
          </summary>
          <div className="manual-core-archives">{renderSlots(latestFirst)}</div>
        </details>
      )}
      {!!other.length && (
        <details className="manual-core-other-slots">
          <summary>查看待采、未授权或休市档（{other.length}）</summary>
          <div className="manual-core-archives">{renderSlots(other)}</div>
        </details>
      )}
    </div>
  );
}

function groupMatch(id: string | null, group: ManualGroupSelection) {
  return (
    group.kind === "all" ||
    (group.kind === "ungrouped" ? id == null : id === group.id)
  );
}

export const stageNames: Record<string, string> = {
  early_candidate: "初期候选",
  initial: "初期候选",
  adjustment_watch: "调整观察",
  diffusion: "扩散已核",
  acceleration: "加速已核",
  retreat: "退潮观察",
  adjusting: "调整观察",
  adjustment_observed: "已有调整依据",
  breakout_pending: "升阶待核",
  breakout_confirmed: "突破已核",
  diffusion_confirmed: "扩散已核",
};
export const basisName = (basis?: string) =>
  basis === "official_close"
    ? "正式收盘"
    : basis === "last_sample"
      ? "盘中留样"
      : "口径待核";
export function priceLevel(label: string, level: ManualItem["support"]) {
  if (!level) return null;
  const sides: Record<string, string> = {
    above: "在参照上方",
    below: "在参照下方",
    at: "等于参照价",
    crossed_at_close: "收盘越过压力",
  };
  return (
    <p>
      {label} · {level.reason || sides[level.state] || "参照待核验"}
      {knownNumber(level.price) && ` · 未复权参照 ${num(level.price)} 元`}
      {level.observed_slot &&
        ` · 判定 ${manualTime(level.observed_slot) || level.observed_slot}`}
      {knownNumber(level.observed_price) &&
        ` · 判定价 ${num(level.observed_price)} 元`}
      {level.annotation_id && ` · 画线 ${level.annotation_id}`}
    </p>
  );
}

export const intradayBoards: Record<string, string> = {
  sealed: "盘中封板",
  resealed: "盘中回封",
  broken: "盘中炸板",
  limit_down: "盘中跌停",
};

export const closeBoards: Record<string, string> = {
  sealed: "收盘涨停",
  limit_up: "收盘涨停",
  limit_down: "收盘跌停",
  broken: "触板未封",
  broken_board: "触板未封",
  normal: "无已确认涨跌停",
  none: "无已确认涨跌停",
};

export function ManualClose({
  session,
  group,
  members,
}: {
  session: ManualSession;
  group: ManualGroupSelection;
  members: ManualItem[];
}) {
  const facts = session.summary;
  const grouped =
    facts?.groups?.filter((entry) => groupMatch(entry.id, group)) || [];
  const [rank, setRank] = useState<"gain" | "pullback">("gain");
  const evidence = new Map(
    session.items.map((member) => [member.instrument_id, member]),
  );
  const names = (ids?: string[]) =>
    ids?.map((id) => evidence.get(id)?.name || id).join("、") || "";
  const ordered = [...grouped].sort((a, b) => {
    const x = rank === "gain" ? a.change_max : a.max_pullback_pct;
    const y = rank === "gain" ? b.change_max : b.max_pullback_pct;
    if (!knownNumber(x) || !knownNumber(y))
      return Number(!knownNumber(x)) - Number(!knownNumber(y));
    const basis = (entry: (typeof grouped)[number]) =>
      rank === "pullback" ? entry.max_pullback_basis : entry.change_basis;
    return (
      Number(basis(b) === "official_close") -
        Number(basis(a) === "official_close") ||
      (rank === "gain" ? y - x : x - y)
    );
  });
  const closeMembers = [...members].sort((a, b) => {
    const x = rank === "gain" ? a.close?.change_pct : a.pullback?.change_pct;
    const y = rank === "gain" ? b.close?.change_pct : b.pullback?.change_pct;
    if (!knownNumber(x) || !knownNumber(y))
      return Number(!knownNumber(x)) - Number(!knownNumber(y));
    return rank === "gain"
      ? y - x
      : Number(b.pullback?.basis === "official_close") -
          Number(a.pullback?.basis === "official_close") || x - y;
  });
  if (
    !facts ||
    (!grouped.length &&
      !members.some(
        (member) => member.close || member.close_observation?.last_sample_slot,
      ))
  )
    return (
      <ManualState
        title="暂无该组盘后总结"
        reason={facts?.reason || session.reason || "等待实际盘后记录。"}
      />
    );
  return (
    <div className="manual-core-reading">
      <div className="manual-core-archive-caption">
        <div>
          <h3>盘后留档</h3>
          <p>
            {facts.as_of
              ? `判定时点 ${manualTime(facts.as_of) || facts.as_of}`
              : "判定时点见逐股记录"}{" "}
            · {manualStatus(facts.state)}
          </p>
        </div>
        <label className="manual-core-rank">
          <span>排序</span>
          <select
            aria-label="排序"
            value={rank}
            onChange={(event) =>
              setRank(event.target.value === "pullback" ? "pullback" : "gain")
            }
          >
            <option value="gain">涨幅</option>
            <option value="pullback">最大回落</option>
          </select>
        </label>
      </div>
      <ReadingLegend />
      {facts.reason && <p className="manual-core-warn">{facts.reason}</p>}
      <GroupReading
        title="组内收盘表现"
        quotes={members.map((member) => ({
          name: member.name,
          change_pct: member.close?.change_pct,
        }))}
        expected={members.length}
      />
      {!!ordered.length && (
        <ul className="manual-core-group-summary">
          {ordered.map((entry) => (
            <li key={entry.id ?? "ungrouped"}>
              <div>
                <strong>{entry.name || "未分组"}</strong>
                <small>
                  <ManualCoverageLine coverage={entry.coverage} />
                  {knownNumber(entry.coverage?.observed_slots) &&
                    ` · 已采 ${entry.coverage.observed_slots}/${entry.coverage.expected_slots} 档`}
                </small>
                {knownNumber(entry.coverage?.close_observed) && (
                  <small>
                    收盘覆盖 {entry.coverage.close_observed}/
                    {entry.instrument_ids?.length ?? "待核"} 只
                  </small>
                )}
              </div>
              <div>
                <span>组内最高涨幅 · {basisName(entry.change_basis)}</span>
                <QuoteChange value={entry.change_max} />
                <small>{names(entry.max_gainer_ids) || "待核"}</small>
              </div>
              <div>
                <span>
                  组内最大回落 ·{" "}
                  {basisName(entry.max_pullback_basis ?? undefined)}
                </span>
                <QuoteChange value={entry.max_pullback_pct} />
                <small>
                  {names(entry.max_pullback_ids) ||
                    (entry.max_pullback_pct === 0 ? "档内未见回落" : "待核")}
                </small>
              </div>
              {entry.stage && (
                <details className="manual-core-close-proof manual-core-stage">
                  <summary>
                    <ChevronRight size={13} />
                    {stageNames[entry.stage.state] || "题材阶段待核"}
                  </summary>
                  <p>
                    {entry.stage.reason || "升阶原件待核验。"}
                    {entry.stage.as_of &&
                      ` · 核验截至 ${manualEvidenceTime(entry.stage.as_of)}`}
                  </p>
                  {entry.stage.milestone_at && (
                    <p>
                      原变化 {manualEvidenceTime(entry.stage.milestone_at)}
                      {entry.stage.milestone_source_id &&
                        ` · 来源 ${entry.stage.milestone_source_id}`}
                    </p>
                  )}
                  {entry.stage.source_id &&
                    entry.stage.source_id !==
                      entry.stage.milestone_source_id && (
                      <p>核验档来源 {entry.stage.source_id}</p>
                    )}
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      <ul className="manual-core-close-stocks" aria-label="逐股盘后事实">
        {closeMembers.map((member) => {
          const boardType = member.close?.board_type;
          const board = closeBoards[boardType || ""];
          const closeSealed =
            boardType === "sealed" || boardType === "limit_up";
          const slot = manualTime(member.first_positive_slot);
          const published = manualTime(member.close?.published_at);
          const pb = member.pullback;
          const intradayBoard = member.intraday_board;
          const prior = member.prior_movement;
          const pair = member.close_observation?.auction_to_close;
          const reading = closingReading(member);
          const hasFacts =
            knownNumber(member.close?.price) ||
            knownNumber(member.close?.change_pct) ||
            !!board ||
            !!pb ||
            !!slot;

          const earlier = grouped.some((entry) =>
            entry.leader_ids?.includes(member.instrument_id),
          );
          const later = grouped.some((entry) =>
            entry.follower_ids?.includes(member.instrument_id),
          );
          return (
            <li key={member.instrument_id}>
              <div
                className={`manual-core-close-stock${hasFacts ? "" : " manual-core-close-gap"}`}
              >
                <div className="manual-core-stock">
                  <strong>{member.name}</strong>
                  <small>{member.instrument_id}</small>
                </div>
                {hasFacts ? (
                  <>
                    <div>
                      <span>收盘</span>
                      <span className="manual-core-quote-line">
                        <QuoteChange value={member.close?.change_pct} />
                        {closeSealed && (
                          <SealedBoardBadge
                            count={member.close?.board_count}
                            fallback="收盘涨停"
                          />
                        )}
                      </span>
                      {knownNumber(member.close?.price) && (
                        <small>{num(member.close.price)} 元</small>
                      )}
                      {!closeSealed && (
                        <small className={board ? "" : "manual-core-warn"}>
                          {board || "板况待核"}
                        </small>
                      )}
                    </div>
                    <div>
                      <span>留档回落</span>
                      <QuoteChange value={pb?.change_pct} />
                      {pb && <small>{basisName(pb.basis)}</small>}
                    </div>
                    <div>
                      <span>上涨首见</span>
                      <strong className={slot ? "" : "manual-core-warn"}>
                        {slot || "待核"}
                      </strong>
                      {slot && (earlier || later) && group.kind !== "all" && (
                        <small>
                          {earlier ? "本组较早留档" : "本组随后留档"}
                        </small>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="manual-core-warn">收盘、回落及首见档待核</p>
                )}
              </div>
              {member.close_observation?.label && (
                <h4 className="core-reading-official-label">
                  <CloseLabel observation={member.close_observation} />
                </h4>
              )}
              {(member.close_observation?.detail || reading) && (
                <p className="manual-core-stock-reading">
                  <SignedReadingText
                    text={member.close_observation?.detail || reading}
                  />
                </p>
              )}
              {pair && (
                <p className="manual-core-stock-reading">
                  {pair.verdict ? (
                    <>
                      竞价 {num(pair.auction_price)} 元（
                      <QuoteChange value={pair.auction_pct} />
                      ）→ 收盘 {num(pair.close_price)} 元（
                      <QuoteChange value={pair.close_pct} />
                      ）。
                      <ReadingMark tone={signedTone(pair.change_pp)}>
                        {pair.verdict}。
                      </ReadingMark>
                    </>
                  ) : (
                    pair.detail
                  )}
                </p>
              )}
              {member.close_observation?.level_reference_note && (
                <p className="core-reading-level-note">
                  <ReadingMark
                    tone={closeLevelTone(
                      member.close_observation.level_references?.[0]?.state,
                    )}
                  >
                    {member.close_observation.level_reference_note}
                  </ReadingMark>
                </p>
              )}
              {member.close_observation?.state === "official" &&
                prior?.basis_date &&
                knownNumber(prior.returns_3d_pct) &&
                knownNumber(member.close?.change_pct) && (
                  <p className="manual-core-stock-reading">
                    截至 {prior.basis_date} 的 3 交易日累计{" "}
                    {percent(prior.returns_3d_pct)}，当日
                    {member.close.change_pct === 0
                      ? "收平"
                      : `收${member.close.change_pct > 0 ? "涨" : "跌"} ${num(Math.abs(member.close.change_pct))}%`}
                    。
                  </p>
                )}
              <details className="manual-core-close-proof">
                <summary>
                  <ChevronRight size={13} />
                  价位与判定依据
                </summary>
                {member.close_observation?.detail && reading && (
                  <p>{reading}</p>
                )}
                {member.close_observation?.state === "official" ? (
                  <>
                    {member.close_observation.level_references?.map((ref) => (
                      <div
                        className="core-reading-level-proof"
                        key={ref.label + ref.lower + ref.upper}
                      >
                        <strong>
                          <ReadingMark tone={closeLevelTone(ref.state)}>
                            {ref.detail}
                          </ReadingMark>
                        </strong>
                        <small>
                          {ref.basis_date} ·{" "}
                          {ref.basis === "automatic"
                            ? "盘前行情计算，盘中留档核验"
                            : "上一交易日原始日线"}
                          {" · "}行情来源 {ref.source_id}
                          {ref.batch_id && ` · 核验批次 ${ref.batch_id}`}
                        </small>
                      </div>
                    ))}
                    {(["support", "resistance"] as const).map((kind) => {
                      const level = member.close_observation?.[kind];
                      return level ? (
                        <p key={kind}>
                          {kind === "support" ? "冻结支撑" : "冻结压力"}{" "}
                          {num(level.price)} 元 · 画线 {level.annotation_id}
                          {level.reason && ` · ${level.reason}`}
                        </p>
                      ) : null;
                    })}
                  </>
                ) : (
                  <>
                    {priceLevel("支撑", member.support)}
                    {priceLevel("压力", member.resistance)}
                  </>
                )}
                {intradayBoard && intradayBoards[intradayBoard.state] && (
                  <p>
                    {intradayBoards[intradayBoard.state]} ·{" "}
                    {manualEvidenceTime(intradayBoard.observed_at) ||
                      "时点待核"}{" "}
                    · 来源 {intradayBoard.source_id}
                    {sealedIntradayBoard(intradayBoard) &&
                      intradayBoard.board_count != null && (
                        <>
                          {" "}
                          ·{" "}
                          <SealedBoardBadge count={intradayBoard.board_count} />
                        </>
                      )}
                  </p>
                )}
                {prior?.basis_date &&
                  (knownNumber(prior.returns_3d_pct) ||
                    knownNumber(prior.returns_5d_pct)) && (
                    <p>
                      前日走势 · {prior.basis_date}
                      {knownNumber(prior.returns_3d_pct) &&
                        ` · 近3交易日 ${percent(prior.returns_3d_pct)}`}
                      {knownNumber(prior.returns_5d_pct) &&
                        ` · 近5交易日 ${percent(prior.returns_5d_pct)}`}
                    </p>
                  )}
                <p>
                  收盘 · {published ? `发布于 ${published}` : "发布时间待核验"}
                </p>
                {pb && (
                  <p>
                    回落 · {manualTime(pb.peak_slot)} {num(pb.peak_price)} 元至{" "}
                    {manualTime(pb.end_slot)} {num(pb.end_price)} 元
                    {pb.basis && ` · ${basisName(pb.basis)}`}
                  </p>
                )}
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ManualAuctionCards({
  rows,
  targetDate,
  outcomes,
  preview = false,
}: {
  rows: ManualItem[];
  targetDate: string | null;
  outcomes: Record<string, string>;
  preview?: boolean;
}) {
  return (
    <ul
      className="manual-core-close-stocks"
      aria-label={preview ? "逐股竞价预期" : "逐股竞价核对"}
    >
      {rows.map((item) => {
        const actual = item.auction;
        const previous = actual?.previous_session;
        const expected = actual?.expectation;
        const result = actual?.comparison;
        const observed = !preview && actual?.state === "observed";
        const verdict = observed ? result?.state || "unknown" : "unknown";
        const actualTime = observed && manualEvidenceTime(actual?.observed_at);
        const comparisonReason =
          result?.reason || actual?.reason || "缺少可比的终态或前日资料。";
        return (
          <li key={item.instrument_id} className="manual-core-auction-card">
            <header>
              <div className="manual-core-stock">
                <strong>{item.name}</strong>
                <small>{item.instrument_id}</small>
              </div>
              {!preview && (
                <span
                  className="manual-core-auction-result"
                  data-state={verdict}
                >
                  {outcomes[verdict] || outcomes.unknown}
                </span>
              )}
            </header>
            <dl
              className="manual-core-auction-comparison"
              data-preview={preview}
            >
              <div>
                <dt>
                  {preview ? "依据日形态" : "前日形态"}
                  {previous?.date && ` · ${previous.date}`}
                </dt>
                <dd className="manual-core-auction-value">
                  <strong>{previous?.label || "前日形态待核"}</strong>
                  {knownNumber(previous?.change_pct) && (
                    <QuoteChange value={previous.change_pct} />
                  )}
                  {knownNumber(previous?.close) && (
                    <span>收盘 {num(previous.close)} 元</span>
                  )}
                </dd>
                {previous?.reason && <dd>{previous.reason}</dd>}
              </div>
              <div>
                <dt>
                  竞价预期
                  {expected?.kind === "directional"
                    ? " · 价格门槛"
                    : expected?.kind === "range"
                      ? " · 历史区间"
                      : ""}
                </dt>
                <dd className="manual-core-auction-value">
                  <strong>{expected?.label || "盘前参考待核"}</strong>
                </dd>
                {expected?.kind === "range" &&
                  knownNumber(expected.lower_pct) &&
                  knownNumber(expected.upper_pct) && (
                    <dd>
                      终态涨跌幅 {percent(expected.lower_pct)} 至{" "}
                      {percent(expected.upper_pct)}
                    </dd>
                  )}
                {expected?.kind === "directional" &&
                  knownNumber(expected.reference_price) && (
                    <dd>
                      竞价
                      {expected.reference_operator === ">"
                        ? "高于"
                        : expected.reference_operator === "<"
                          ? "低于"
                          : "对照"}{" "}
                      {num(expected.reference_price)} 元
                      {knownNumber(expected.strength_reference_price) && (
                        <>
                          ，
                          {expected.strength_reference_operator === "<"
                            ? "跌破"
                            : "越过"}{" "}
                          {num(expected.strength_reference_price)} 元
                          {expected.strength_reference_label &&
                            `（${expected.strength_reference_label}）`}
                          {expected.strength_reference_operator === "<"
                            ? "观察弱势加深"
                            : "观察进一步走强"}
                        </>
                      )}
                    </dd>
                  )}
                {expected?.reason && <dd>{expected.reason}</dd>}
                {expected?.kind === "range" && expected.source_type && (
                  <dd title={expected.source_id || undefined}>
                    {expected.source_type}
                    {knownNumber(expected.sample_count) &&
                      ` · ${expected.sample_count} 例`}
                  </dd>
                )}
              </div>
              {!preview && (
                <div>
                  <dt>竞价终态{targetDate && ` · ${targetDate}`}</dt>
                  {!observed && actual?.scope_state === "included" && (
                    <dd>
                      <strong>已入当日名单 · 终态报价待核</strong>
                    </dd>
                  )}
                  {!observed && actual?.scope_state === "outside" && (
                    <dd>
                      <strong>未入当日冻结名单</strong>
                    </dd>
                  )}
                  {observed && (
                    <dd className="manual-core-auction-value">
                      <strong>{num(actual?.auction_price)} 元</strong>
                      <span>
                        竞价涨跌幅 <QuoteChange value={actual?.auction_pct} />
                      </span>
                    </dd>
                  )}
                  <dd>{comparisonReason}</dd>
                  {actualTime && <dd>来源批次 {actualTime}</dd>}
                </div>
              )}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

export function ManualAuction({
  session,
  group,
}: {
  session: ManualSession;
  group: ManualGroupSelection;
}) {
  const view = session.auction;
  if (!view)
    return <ManualState title="暂无核心竞价档案" reason={session.reason} />;
  const next = view.next_reference;
  const rows = view.items.filter(
    (item) => item.auction && memberInGroup(item, group),
  );
  const sameTarget = next?.target_date === session.date;
  const covered = new Set(
    sameTarget ? rows.map((item) => item.instrument_id) : [],
  );
  const nextRows =
    next?.items.filter(
      (item) =>
        item.auction &&
        memberInGroup(item, group) &&
        !covered.has(item.instrument_id),
    ) || [];
  const observed = rows.filter((item) => item.auction?.state === "observed");
  const outside = rows.filter(
    (item) => item.auction?.scope_state === "outside",
  ).length;
  const pendingQuote = rows.filter(
    (item) =>
      item.auction?.scope_state === "included" &&
      item.auction.state !== "observed",
  ).length;
  const outcomes: Record<string, string> = {
    above: "超预期",
    within: "符合预期",
    below: "低于预期",
    flat: "平开",
    unknown: "资料不足",
  };
  const counts = new Map<string, number>();
  for (const row of rows) {
    const state =
      row.auction?.state === "observed"
        ? (row.auction.comparison?.state ?? "unknown")
        : "unknown";
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const ranked = [...rows].sort(
    (a, b) =>
      Number(b.auction?.state === "observed") -
      Number(a.auction?.state === "observed"),
  );
  const uniformGap =
    rows.length > 0 &&
    !observed.length &&
    rows[0].auction?.reason &&
    rows.every((row) => row.auction?.reason === rows[0].auction?.reason)
      ? rows[0].auction?.reason
      : null;
  return (
    <div className="manual-core-reading">
      <section className="manual-core-auction-section" aria-label="所选日竞价">
        <div className="manual-core-archive-caption">
          <h3>{view.preview ? "当日竞价预期" : "当日竞价终态对照"}</h3>
          <span>
            {session.date} ·{" "}
            {view.preview
              ? "等待终态"
              : rows.length
                ? `本组终态报价 ${observed.length}/${rows.length}`
                : manualStatus(view.state)}
          </span>
        </div>
        {!view.preview && (outside > 0 || pendingQuote > 0) && (
          <p className="manual-core-warn">
            {[
              outside > 0 && `本组 ${outside} 只未入当日冻结名单`,
              pendingQuote > 0 &&
                `${pendingQuote} 只已入名单，缺少可核验的终态报价`,
            ]
              .filter(Boolean)
              .join("；")}
            。
            <a className="text-link" href={`#auction?date=${session.date}`}>
              查看当日早盘竞价
            </a>
          </p>
        )}
        {!view.preview && rows.length > 0 && (
          <div className="manual-core-auction-totals" aria-label="本组竞价结果">
            {Object.entries(outcomes)
              .filter(([key]) => counts.has(key))
              .map(([key, label]) => (
                <span
                  key={key}
                  className="manual-core-auction-result"
                  data-state={key}
                >
                  {label} {counts.get(key)} 只
                </span>
              ))}
          </div>
        )}
        {(uniformGap ||
          (!rows.length || view.preview ? view.reason : null)) && (
          <p className="manual-core-warn">{uniformGap || view.reason}</p>
        )}
        {next && (!sameTarget || nextRows.length > 0 || !rows.length) && (
          <details
            key={`${next.basis_date}-${group.kind}-${group.kind === "group" ? group.id : ""}`}
            className="manual-core-auction-next"
            open={!rows.length}
          >
            <summary>
              <strong>
                {sameTarget ? "当日竞价预期" : "下一交易日竞价预期"}
              </strong>
              <span>
                {next.target_date || "目标交易日待核"} · {nextRows.length} 只
              </span>
            </summary>
            <div className="manual-core-auction-preview">
              <p>
                收盘依据 {next.basis_date}
                {next.scope && ` · ${next.scope}`}
              </p>
              {next.state !== "ready" && next.reason && (
                <p className="manual-core-warn">{next.reason}</p>
              )}
              {nextRows.length ? (
                <ManualAuctionCards
                  rows={nextRows}
                  targetDate={next.target_date}
                  outcomes={outcomes}
                  preview
                />
              ) : (
                <ManualState title="本组暂无可核验的竞价预期" />
              )}
            </div>
          </details>
        )}
        {ranked.length ? (
          <ManualAuctionCards
            rows={ranked}
            targetDate={session.date}
            outcomes={outcomes}
            preview={view.preview}
          />
        ) : (
          <ManualState title="本组暂无当日竞价终态" />
        )}
        {view.source_snapshot_id && (
          <details className="manual-core-close-proof">
            <summary>
              <ChevronRight size={13} />
              竞价来源快照
            </summary>
            <p>
              {view.source_snapshot_id}
              {view.as_of && ` · 批次 ${manualTime(view.as_of) || view.as_of}`}
            </p>
          </details>
        )}
      </section>
    </div>
  );
}
