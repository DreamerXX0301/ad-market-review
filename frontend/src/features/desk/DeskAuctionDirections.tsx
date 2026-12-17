import { useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { integer, num } from "../../lib/format";
import { ErrorBox } from "../../components/UI";
import { Change, DataRows, FindInput, Note, Seg } from "./Prototype";
import {
  highRatio,
  highShare,
  openingCount,
  openingKeys,
  openings,
  type AuctionFilter,
} from "./auctionData";
import {
  directionResonance,
  responseLabels,
  type AuctionDirections,
  type ResponseKey,
} from "./auctionDirections";
import { DirectionName } from "./DeskAuctionOverview";

export default function DeskAuctionDirections({
  date,
  previous,
  initial,
  topics,
  choose,
}: {
  date: string;
  previous: string;
  initial?: ResponseKey;
  topics: AuctionDirections;
  choose: (filter: AuctionFilter) => void;
}) {
  const defaultKind = topics.focusCount ? "focus" : "all";
  const [kind, setKind] = useState(defaultKind);
  const [response, setResponse] = useState(initial || "");
  const [query, search] = useState("");
  const result = useApi<Row>("/market/auction/resonance?date=" + date);
  const matches = makeFuzzyMatcher(query);
  const resonance = useMemo(
    () => directionResonance(topics, result.data, previous),
    [topics, result.data, previous],
  );
  const groups = topics.directions.filter(
    (r) =>
      (kind === "all" ||
        (kind === "focus" ? !r.attribute : kind === r.group.kind)) &&
      (!response || r.response === response) &&
      matches(r.group.name, r.group.topic_code),
  );
  const reset = () => {
    setKind(defaultKind);
    setResponse("");
    search("");
  };
  return (
    <div className="stack aq-directions">
      <div className="aq-tools">
        <Seg
          label="方向类型"
          value={kind}
          onChange={setKind}
          items={[
            ["focus", "行业与题材"],
            ["industry", "行业"],
            ["concept", "全部概念"],
            ["all", "全部关联"],
          ]}
        />
        <select
          aria-label="高开响应"
          value={response}
          onChange={(e) => setResponse(e.target.value)}
        >
          <option value="">全部响应</option>
          {Object.entries(responseLabels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <FindInput
          label="搜索关联方向"
          placeholder="方向名称、代码或拼音"
          value={query}
          change={search}
        />
        <span className="sub" role="status">
          {groups.length} 个方向
        </span>
        <button className="link" type="button" onClick={reset}>
          清除条件
        </button>
      </div>
      <p className="sub">
        扶摇原成员档案 · 含通用属性共确认 {topics.classified}{" "}
        只。点名称看整组，点开盘家数看对应股票。≥ 为已知下界，跨组股票不能累加。
        {kind === "focus" &&
          "已收起 " +
            topics.directions.filter((d) => d.attribute).length +
            " 个通用属性。"}
        {topics.rejected > 0 &&
          "已隔离 " + topics.rejected + " 组无法核验的归属。"}
      </p>
      <DataRows
        key={JSON.stringify([kind, response, query])}
        caption="竞价方向关联"
        rows={groups}
        rowKey={(r) => r.key}
        heads={[
          "方向",
          "响应",
          "有效 / 样本",
          ...openingKeys.map((key) => openings[key]),
          "高开占比",
          "中位涨幅",
          "平均涨幅",
          "前20命中",
          "集中倍数",
          "成员档案日",
        ]}
        sortBy={[
          (r) => r.group.name,
          (r) => responseLabels[r.response],
          (r) => r.stats.count,
          ...openingKeys.map(
            (key) => (r: (typeof groups)[number]) =>
              key === "missing" || r.stats.count ? r.stats[key] : null,
          ),
          (r) => highRatio(r.stats),
          (r) => r.stats.median,
          (r) => r.stats.avg,
          (r) => resonance.get(r.key)?.top_count,
          (r) => resonance.get(r.key)?.concentration_lift,
          (r) => r.group.members_observed_date,
        ]}
        cells={(r) => {
          const evidence = resonance.get(r.key);
          return [
            <button
              className="aq-row-name"
              type="button"
              onClick={() => choose({ topic: r.key })}
            >
              <DirectionName direction={r} />
              <small>
                {r.group.topic_code} <ArrowUpRight size={12} />
              </small>
            </button>,
            <span data-response={r.response}>
              {responseLabels[r.response]}
            </span>,
            <span>
              {r.stats.count} / {r.group.members_complete ? "" : "≥"}
              {r.stats.total}
            </span>,
            ...openingKeys.map((key) =>
              r.stats[key] ? (
                <button
                  className={
                    "link aq-count " +
                    (key === "up" ? "up" : key === "down" ? "dn" : "")
                  }
                  aria-label={
                    r.group.name + "，" + openings[key] + r.stats[key] + "只"
                  }
                  onClick={() => choose({ topic: r.key, opening: key })}
                  type="button"
                >
                  {r.stats[key]}
                </button>
              ) : (
                openingCount(r.stats, key)
              ),
            ),
            highShare(r.stats),
            <Change value={r.stats.median} />,
            <Change value={r.stats.avg} />,
            integer(evidence?.top_count),
            num(evidence?.concentration_lift),
            r.group.members_observed_date,
          ];
        }}
        reset={reset}
        size={10}
      />
      {result.error && (
        <ErrorBox message={result.error} retry={result.reload} />
      )}
      <Note>
        成组高开需至少 2
        只高开且占组内有效报价过半。先按响应类型，再按高开家数、占比、中位涨幅降序。单只高开只说明本次已见一只。
        前 20
        按全部有效竞价涨幅取前列，可能包含低开。集中倍数是组内前列占比与全部有效样本前列占比之比。
        {result.loading && !result.data
          ? "正在读取共振数据。"
          : "样本不足 3 只、无有效报价或共振档案不匹配时，前列指标留空。"}
      </Note>
    </div>
  );
}
