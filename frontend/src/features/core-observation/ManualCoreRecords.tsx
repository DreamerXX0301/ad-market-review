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

export function ManualMembers({
  members,
  market,
  groups,
  chartDate,
  onChart,
  onEdit,
  onStart,
}: {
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
      <div
        className="manual-core-member-grid manual-core-list-labels"
        aria-hidden="true"
      >
        <span>股票</span>
        <span className="manual-core-member-groups">所属分组</span>
        <span>最新留档</span>
        <span>首见档</span>
        <span>操作</span>
      </div>
      <ul aria-label="分组股票">
        {members.map((member) => {
          const quote = quotes.get(member.instrument_id);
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
                </div>
                <span className="manual-core-member-groups">
                  {memberLabels(member, names) || "未分组"}
                </span>
                <div className="manual-core-stock-metric">
                  <span className="manual-core-quote-line">
                    <QuoteChange value={quote?.change_pct} />
                    {quoteBoard && (
                      <SealedBoardBadge count={quoteBoard.board_count} />
                    )}
                  </span>
                  {observation && (
                    <small>
                      {observation}
                      {quote?.clock_quality === "batch_time_only" && " 批次"}
                    </small>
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

function observedLevelReading(
  observation: ManualObservedLevels,
  point: "本档" | "收盘",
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
    if (!level) return `缺少冻结${name}线`;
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
  return `${[movement, range, ...observedLevelReading(observation, "收盘")].filter(Boolean).join("。")}。`;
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
        <details
          key={archive.slot}
          className="manual-core-archive"
          open={archive === latestObserved || undefined}
        >
          <summary>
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
          </summary>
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
                        {knownNumber(item.price) && ` · ${num(item.price)} 元`}
                      </small>
                      {item.source_sha256 && (
                        <small
                          className="manual-core-source"
                          title={item.source_sha256}
                        >
                          来源指纹 {item.source_sha256.slice(0, 12)}…
                        </small>
                      )}
                      {reading && (
                        <p className="manual-core-stock-reading">{reading}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </details>
      );
    });
  }
  return (
    <div className="manual-core-reading">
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
      <div className="manual-core-archive-caption">
        <h3>5分钟原档</h3>
        <span>{due.length} 档有采集状态</span>
      </div>
      {!due.length && (
        <ManualState title="暂无5分钟档案" reason={session.reason} />
      )}
      <div className="manual-core-archives">{renderSlots(latestFirst)}</div>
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

const stageNames: Record<string, string> = {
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
const basisName = (basis?: string) =>
  basis === "official_close"
    ? "正式收盘"
    : basis === "last_sample"
      ? "盘中留样"
      : "口径待核";
function priceLevel(label: string, level: ManualItem["support"]) {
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

const intradayBoards: Record<string, string> = {
  sealed: "盘中封板",
  resealed: "盘中回封",
  broken: "盘中炸板",
  limit_down: "盘中跌停",
};

const closeBoards: Record<string, string> = {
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
      {facts.reason && <p className="manual-core-warn">{facts.reason}</p>}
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
              {reading && (
                <p className="manual-core-stock-reading">{reading}</p>
              )}
              <details className="manual-core-close-proof">
                <summary>
                  <ChevronRight size={13} />
                  支撑与判定依据
                </summary>
                {member.close_observation?.state === "official" ? (
                  <>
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
  preview = false,
}: {
  rows: ManualItem[];
  targetDate: string | null;
  preview?: boolean;
}) {
  return (
    <ul className="manual-core-close-stocks" aria-label="核心竞价股票">
      {rows.map((item) => {
        const actual = item.auction;
        const previous = actual?.previous_session;
        const expected = actual?.expectation;
        const result = actual?.comparison;
        const actualTime = manualEvidenceTime(actual?.observed_at);
        return (
          <li key={item.instrument_id} className="manual-core-auction-card">
            <header>
              <div className="manual-core-stock">
                <strong>{item.name}</strong>
                <small>{item.instrument_id}</small>
              </div>
              <span
                className="manual-core-auction-result"
                data-state={result?.state || "unknown"}
                title={result?.reason}
              >
                {preview ? "等待终态" : result?.label || "待核验"}
              </span>
            </header>
            <dl className="manual-core-auction-comparison">
              <div>
                <dt>前日形态{previous?.date && ` · ${previous.date}`}</dt>
                <dd className="manual-core-auction-value">
                  <strong>{previous?.label || "待核验"}</strong>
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
                <dt>09:25 终态预期</dt>
                <dd className="manual-core-auction-value">
                  <strong>{expected?.label || "待核验"}</strong>
                  {expected?.kind === "range" &&
                    knownNumber(expected.lower_pct) &&
                    knownNumber(expected.upper_pct) && (
                      <span>
                        {percent(expected.lower_pct)} 至{" "}
                        {percent(expected.upper_pct)}
                      </span>
                    )}
                  {expected?.kind === "directional" &&
                    knownNumber(expected.reference_price) && (
                      <span>
                        {expected.reference_operator === ">"
                          ? "高于"
                          : expected.reference_operator === "<"
                            ? "低于"
                            : "对照昨收"}{" "}
                        {num(expected.reference_price)} 元
                      </span>
                    )}
                </dd>
                {knownNumber(expected?.strength_reference_price) && (
                  <dd>
                    {expected.strength_reference_operator === ">"
                      ? "高于"
                      : expected.strength_reference_operator === "<"
                        ? "低于"
                        : "参照"}{" "}
                    {num(expected.strength_reference_price)} 元
                    {expected.strength_reference_label &&
                      `（${expected.strength_reference_label}）`}
                  </dd>
                )}
                {expected?.reason && <dd>{expected.reason}</dd>}
                {expected?.source_type && (
                  <dd title={expected.source_id || undefined}>
                    {expected.source_type}
                    {knownNumber(expected.sample_count) &&
                      ` · ${expected.sample_count} 例`}
                  </dd>
                )}
              </div>
              <div>
                <dt>
                  竞价终态{targetDate && ` · ${targetDate}`}
                  {actualTime && ` · ${actualTime}`}
                </dt>
                <dd className="manual-core-auction-value">
                  {preview ? (
                    <span className="muted">待终态核验</span>
                  ) : (
                    <QuoteChange value={actual?.auction_pct} />
                  )}
                  {knownNumber(actual?.auction_price) && (
                    <span>{num(actual.auction_price)} 元</span>
                  )}
                </dd>
                <dd>{result?.reason || actual?.reason || "终态资料待核验"}</dd>
              </div>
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
  const coverage =
    group.kind === "all"
      ? view.coverage
      : {
          observed: rows.filter((item) => item.auction?.state === "observed")
            .length,
          expected: rows.length,
        };
  return (
    <div className="manual-core-reading">
      {next && (!sameTarget || nextRows.length > 0 || !rows.length) && (
        <section className="manual-core-auction-section">
          <div className="manual-core-archive-caption">
            <h3>{sameTarget ? "当日竞价预期" : "下一交易日竞价预期"}</h3>
            <span>
              收盘依据 {next.basis_date} ·{" "}
              {next.target_date || "目标交易日待核"}
            </span>
          </div>
          {next.scope && <p className="muted">{next.scope}</p>}
          {next.reason && <p className="manual-core-warn">{next.reason}</p>}
          {nextRows.length ? (
            <ManualAuctionCards
              rows={nextRows}
              targetDate={next.target_date}
              preview
            />
          ) : (
            <ManualState title="本组暂无可核验的竞价预期" />
          )}
        </section>
      )}
      <section className="manual-core-auction-section">
        <div className="manual-core-archive-caption">
          <h3>{view.preview ? "当日竞价预期" : "当日竞价终态对照"}</h3>
          <span>
            {session.date} · {manualStatus(view.state)}
            {coverage?.expected != null && (
              <>
                {" "}
                · <ManualCoverageLine coverage={coverage} />
              </>
            )}
          </span>
        </div>
        {view.reason && <p className="manual-core-warn">{view.reason}</p>}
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
        {rows.length ? (
          <ManualAuctionCards
            rows={rows}
            targetDate={session.date}
            preview={view.preview}
          />
        ) : (
          <ManualState title="本组暂无当日竞价终态" />
        )}
      </section>
    </div>
  );
}
