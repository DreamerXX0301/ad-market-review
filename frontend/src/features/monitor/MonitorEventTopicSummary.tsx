import { useId, useMemo, useState } from "react";
import type { Row } from "../../lib/api";
import { percent, tone } from "../../lib/format";
import { monitorChangeValue } from "./MonitorTodayChange";
import "./MonitorEventTopicSummary.css";

const lanes = [
  ["industry", "行业"],
  ["concept", "概念"],
] as const;
const visibleGroupCount = 5;
type TopicKind = (typeof lanes)[number][0];
type TopicStock = {
  id: string;
  name: string;
  code: string;
  change: number | null;
};
type TopicGroup = {
  id: string;
  name: string;
  stocks: TopicStock[];
  known: number;
  mean: number | null;
};
type Props = {
  rows: Row[];
  topicDate?: string;
  selectedTopicId?: string;
  onLocate: (instrumentId: string) => void;
};

export function buildMonitorEventTopicSummary(rows: Row[], topicDate?: string) {
  const groups: Record<TopicKind, Map<string, TopicGroup>> = {
    industry: new Map(),
    concept: new Map(),
  };
  const seen = new Set<string>();
  const stamp = topicDate ? Date.parse(`${topicDate}T00:00:00Z`) : NaN;
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString().slice(0, 10) !== topicDate
  )
    return { industry: [], concept: [] };
  for (const row of rows) {
    const id = row.instrument_id;
    if (
      typeof id !== "string" ||
      !id ||
      seen.has(id) ||
      row.topic_date !== topicDate ||
      !Array.isArray(row.current_topics)
    )
      continue;
    seen.add(id);
    const stock: TopicStock = {
      id,
      name: row.name || row.code || id,
      code: row.code || id.split(".")[0],
      // The full-day feed supplies the same current quote for each alert
      // belonging to a stock. Keep the reminder table's close precedence.
      change: monitorChangeValue(row),
    };
    const topics = new Set<string>();
    for (const topic of row.current_topics) {
      if (
        (topic?.kind !== "industry" && topic?.kind !== "concept") ||
        typeof topic.topic_id !== "string" ||
        !topic.topic_id.trim() ||
        typeof topic.name !== "string" ||
        !topic.name.trim() ||
        topics.has(topic.topic_id)
      )
        continue;
      topics.add(topic.topic_id);
      const kind: TopicKind = topic.kind;
      let group = groups[kind].get(topic.topic_id);
      if (!group) {
        group = {
          id: topic.topic_id,
          name: topic.name,
          stocks: [],
          known: 0,
          mean: null,
        };
        groups[kind].set(group.id, group);
      }
      group.stocks.push(stock);
    }
  }

  const ranked = (kind: TopicKind) =>
    [...groups[kind].values()]
      .map((group) => {
        const known = group.stocks.filter((stock) => stock.change !== null);
        const mean = known.length
          ? known.reduce((sum, stock) => sum + stock.change! / known.length, 0)
          : null;
        return { ...group, known: known.length, mean };
      })
      .sort(
        (left, right) =>
          right.stocks.length - left.stocks.length ||
          right.known - left.known ||
          left.name.localeCompare(right.name, "zh-CN") ||
          left.id.localeCompare(right.id),
      );
  return { industry: ranked("industry"), concept: ranked("concept") };
}

function compareStocks(left: TopicStock, right: TopicStock) {
  return (
    (right.change ?? -Infinity) - (left.change ?? -Infinity) ||
    left.id.localeCompare(right.id)
  );
}

export default function MonitorEventTopicSummary({
  rows,
  topicDate,
  selectedTopicId,
  onLocate,
}: Props) {
  const groups = useMemo(
    () => buildMonitorEventTopicSummary(rows, topicDate),
    [rows, topicDate],
  );
  const [expanded, setExpanded] = useState<string>();
  const panelId = useId();
  const selected = [...groups.industry, ...groups.concept].find(
    (group) => group.id === expanded,
  );
  if (!groups.industry.length && !groups.concept.length) return null;
  return (
    <section className="monitor-event-topic-summary" aria-label="行业概念速览">
      <p>当前筛选个股平均涨幅</p>
      {lanes.map(([kind, label]) => {
        const lane = groups[kind];
        if (!lane.length) return null;
        const pinned = lane.filter(
          (group) => group.id === selectedTopicId || group.id === expanded,
        );
        const visible = [
          ...lane
            .filter((group) => !pinned.includes(group))
            .slice(0, visibleGroupCount - pinned.length),
          ...pinned,
        ].sort((left, right) => lane.indexOf(left) - lane.indexOf(right));
        return (
          <div className="monitor-event-topic-lane" key={kind}>
            <span>{label}</span>
            <div
              className="monitor-event-topic-chips"
              role="group"
              aria-label={`${label}平均涨幅`}
            >
              {visible.map((group) => (
                <button
                  type="button"
                  key={group.id}
                  className="monitor-event-topic-chip"
                  aria-expanded={selected?.id === group.id}
                  aria-controls={
                    selected?.id === group.id ? panelId : undefined
                  }
                  title={`${group.name}（${group.id}） · 有效涨幅 ${group.known}/${group.stocks.length} 只`}
                  onClick={() =>
                    setExpanded((current) =>
                      current === group.id ? undefined : group.id,
                    )
                  }
                >
                  <span className="monitor-event-topic-name">{group.name}</span>
                  <strong className={tone(group.mean)}>
                    {percent(group.mean)}
                  </strong>
                  <small>
                    {group.known === group.stocks.length
                      ? group.stocks.length
                      : `${group.known}/${group.stocks.length}`}
                    只
                  </small>
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {selected && (
        <div
          id={panelId}
          className="monitor-event-topic-members"
          role="region"
          aria-label={`${selected.name}匹配个股`}
        >
          <p>
            <strong>{selected.name}</strong>
            <span>
              有效涨幅 {selected.known}/{selected.stocks.length} 只 ·
              点股票定位到提醒
            </span>
          </p>
          <ul>
            {[...selected.stocks].sort(compareStocks).map((stock) => (
              <li key={stock.id}>
                <button
                  type="button"
                  aria-label={`定位到${stock.name} ${stock.code}的提醒`}
                  onClick={() => onLocate(stock.id)}
                >
                  <span className="monitor-event-topic-name">{stock.name}</span>
                  <small>{stock.code}</small>
                  <strong className={tone(stock.change)}>
                    {percent(stock.change)}
                  </strong>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
