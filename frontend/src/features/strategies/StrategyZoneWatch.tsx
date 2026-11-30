import type { Row } from "../../lib/api";
import "./StrategyZoneWatch.css";

type ZoneWatchNote = {
  key: string;
  label: string;
  reason: string;
  observe: string;
  confirm: string;
  invalidate: string;
  zone?: { lower_price: number; upper_price: number };
};
type ZoneWatchEntry = { row: Row; rank: number };
type AnnualLimitState = "qualified" | "below_threshold" | "unknown";
type AnnualLimitProof = { confirmedCount: number; state: AnnualLimitState };
type AnnualLimitWatch = {
  minimumCount: number;
  startDate: string;
  endDate: string;
  proof: Map<string, AnnualLimitProof>;
  counts: Record<AnnualLimitState, number>;
};
type ZoneWatch = {
  branches: { key: string; label: string; entries: ZoneWatchEntry[] }[];
  notes: Map<string, ZoneWatchNote[]>;
  annualLimit: AnnualLimitWatch | null;
};
export type ZoneWatchFilter = {
  branch: string;
  priorityOnly: boolean;
  annualLimitOnly: boolean;
};
export const defaultZoneWatchFilter: ZoneWatchFilter = {
  branch: "",
  priorityOnly: false,
  annualLimitOnly: false,
};

const priorityLimit = 3;
const price = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

function annualLimitWatch(
  value: Row | undefined,
  day: string,
  candidates: Map<string, Row>,
): AnnualLimitWatch | null {
  const minimumCount = value?.minimum_count;
  const startDate = value?.start_date;
  const endDate = value?.end_date;
  if (
    !Number.isSafeInteger(minimumCount) ||
    minimumCount < 1 ||
    typeof startDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
    typeof endDate !== "string" ||
    endDate !== day ||
    startDate.slice(0, 4) !== endDate.slice(0, 4) ||
    startDate > endDate ||
    !Array.isArray(value?.items)
  )
    return null;

  const proof = new Map<string, AnnualLimitProof>();
  for (const item of value.items) {
    const id = item?.instrument_id;
    const count = item?.confirmed_count;
    const state = item?.state;
    if (
      !candidates.has(id) ||
      proof.has(id) ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      (state !== "qualified" &&
        state !== "below_threshold" &&
        state !== "unknown") ||
      (state === "qualified") !== count >= minimumCount
    )
      continue;
    proof.set(id, { confirmedCount: count, state });
  }
  const counts = {
    qualified: 0,
    below_threshold: 0,
    unknown: candidates.size - proof.size,
  };
  for (const entry of proof.values()) counts[entry.state] += 1;
  return { minimumCount, startDate, endDate, proof, counts };
}

/** An old or unrelated saved run keeps the standard table with no added filters. */
export function strategyZoneWatch(
  run: Row | null,
  candidates: Row[],
): ZoneWatch | null {
  const value = run?.zone_watch;
  if (
    value?.version !== "horizontal-zone-watch-v1" ||
    value.business_date !== run?.business_date ||
    value.priority_limit !== priorityLimit ||
    !Array.isArray(value.branches) ||
    !value.branches.length
  )
    return null;

  const byId = new Map(candidates.map((row) => [row.instrument_id, row]));
  const notes = new Map<string, ZoneWatchNote[]>();
  const branches: ZoneWatch["branches"] = [];
  for (const branch of value.branches) {
    if (
      typeof branch?.key !== "string" ||
      typeof branch.label !== "string" ||
      !Array.isArray(branch.items)
    )
      return null;
    const { key, label } = branch;
    const entries: ZoneWatchEntry[] = [];
    const seen = new Set<string>();
    for (const item of branch.items) {
      const id = item?.instrument_id;
      const row = byId.get(id);
      if (!row || seen.has(id) || !Number.isInteger(item.rank) || item.rank < 1)
        continue;
      const { rank, reason, observe, confirm, invalidate, zone } = item;
      if (
        ![reason, observe, confirm, invalidate].every(
          (text) => typeof text === "string" && text.trim(),
        )
      )
        continue;
      seen.add(id);
      entries.push({ row, rank });
      const note = { key, label, reason, observe, confirm, invalidate, zone };
      const rowNotes = notes.get(id);
      if (rowNotes) rowNotes.push(note);
      else notes.set(id, [note]);
    }
    entries.sort((a, b) => a.rank - b.rank);
    branches.push({ key, label, entries });
  }
  return {
    branches,
    notes,
    annualLimit: annualLimitWatch(
      value.year_limit_up,
      value.business_date,
      byId,
    ),
  };
}

export function zoneWatchTableRows(
  candidates: Row[],
  watch: ZoneWatch | null,
  filter: ZoneWatchFilter,
): Row[] {
  if (!watch) return candidates;
  const annualLimit = filter.annualLimitOnly ? watch.annualLimit : null;
  const qualifies = (row: Row) =>
    annualLimit?.proof.get(row.instrument_id)?.state === "qualified";
  if (!filter.branch && !filter.priorityOnly)
    return annualLimit ? candidates.filter(qualifies) : candidates;
  const branches = filter.branch
    ? watch.branches.filter((branch) => branch.key === filter.branch)
    : watch.branches;
  const uniqueRows = new Map<string, Row>();
  for (const branch of branches) {
    const entries = annualLimit
      ? branch.entries.filter(({ row }) => qualifies(row))
      : branch.entries;
    const visible = filter.priorityOnly
      ? entries.slice(0, priorityLimit)
      : entries;
    for (const { row } of visible) uniqueRows.set(row.instrument_id, row);
  }
  return [...uniqueRows.values()];
}

export default function StrategyZoneWatch({
  watch,
  filter,
  onFilter,
}: {
  watch: ZoneWatch;
  filter: ZoneWatchFilter;
  onFilter: (filter: ZoneWatchFilter) => void;
}) {
  const annualLimit = watch.annualLimit;
  const annualLimitOnly = !!annualLimit && filter.annualLimitOnly;
  return (
    <div className="strategy-zone-filters">
      <label>
        形态
        <select
          aria-label="筛选水平价区形态"
          value={filter.branch}
          onChange={(event) =>
            onFilter({ ...filter, branch: event.target.value })
          }
        >
          <option value="">全部形态</option>
          {watch.branches.map((branch) => {
            const count = annualLimitOnly
              ? branch.entries.filter(
                  ({ row }) =>
                    annualLimit.proof.get(row.instrument_id)?.state ===
                    "qualified",
                ).length
              : branch.entries.length;
            return (
              <option key={branch.key} value={branch.key}>
                {branch.label}（{count}）
              </option>
            );
          })}
        </select>
      </label>
      <label title="按形态内的规则排序，历史对照尚未显示稳定优势">
        <input
          type="checkbox"
          checked={filter.priorityOnly}
          onChange={(event) =>
            onFilter({ ...filter, priorityOnly: event.target.checked })
          }
        />
        只看各类前 {priorityLimit} 只
      </label>
      {annualLimit && (
        <div className="strategy-zone-annual-filter">
          <label>
            <input
              type="checkbox"
              checked={annualLimitOnly}
              onChange={(event) =>
                onFilter({ ...filter, annualLimitOnly: event.target.checked })
              }
            />
            只看年内收盘涨停至少 {annualLimit.minimumCount} 次
          </label>
          <small
            className="muted"
            title={`${annualLimit.startDate} 至 ${annualLimit.endDate}，含运行日`}
          >
            全部形态 {annualLimit.counts.qualified} 只达标 ·{" "}
            {annualLimit.counts.below_threshold} 只未达标 ·{" "}
            {annualLimit.counts.unknown} 只待核验
          </small>
        </div>
      )}
    </div>
  );
}

export function ZoneWatchAnnualLimitEvidence({
  watch,
  instrumentId,
}: {
  watch: ZoneWatch;
  instrumentId: string;
}) {
  const annualLimit = watch.annualLimit;
  if (!annualLimit) return null;
  const proof = annualLimit.proof.get(instrumentId);
  const threshold = `${annualLimit.minimumCount} 次`;
  return (
    <section className="strategy-zone-evidence">
      <strong>年内收盘涨停</strong>
      <span className="muted">
        {" "}
        · {annualLimit.startDate} 至 {annualLimit.endDate}
      </span>
      <p>
        {proof && `已核验 ${proof.confirmedCount} 次 · `}
        {proof?.state === "qualified"
          ? `满足至少 ${threshold}的条件`
          : proof?.state === "below_threshold"
            ? `未达到 ${threshold}`
            : `是否达到 ${threshold}待核验`}
      </p>
    </section>
  );
}

export function ZoneWatchEvidence({ notes }: { notes: ZoneWatchNote[] }) {
  return notes.map(
    ({ key, label, reason, observe, confirm, invalidate, zone }) => (
      <section key={key} className="strategy-zone-evidence">
        <strong>{label}</strong>
        {zone &&
          Number.isFinite(zone.lower_price) &&
          Number.isFinite(zone.upper_price) && (
            <span className="muted">
              {" "}
              · 价区 {price.format(zone.lower_price)}–
              {price.format(zone.upper_price)} 元
            </span>
          )}
        <p>{reason}</p>
        <dl>
          <dt>观察</dt>
          <dd>{observe}</dd>
          <dt>确认</dt>
          <dd>{confirm}</dd>
          <dt>失效</dt>
          <dd>{invalidate}</dd>
        </dl>
      </section>
    ),
  );
}
