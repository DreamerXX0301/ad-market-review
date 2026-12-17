import { useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, History } from "lucide-react";
import type { Row } from "../../lib/api";
import { amount, percent } from "../../lib/format";
import { Change, Head, Note, Seg } from "./Prototype";
import {
  auctionOpening,
  highShare,
  openingCount,
  openingKeys,
  openings,
  type AuctionFilter,
  type AuctionSample,
  type Distribution,
  type Opening,
} from "./auctionData";
import {
  directionHint,
  directionPreview,
  responseLabels,
  type AuctionDirections,
  type AuctionDirection,
  type ResponseKey,
} from "./auctionDirections";

type Choose = (filter: AuctionFilter) => void;
type OverviewProps = {
  sample: AuctionSample;
  topics: AuctionDirections | null;
  eventGap: ReactNode;
  directionGap: ReactNode;
  quick: boolean;
  choose: Choose;
  showResponse: (response: ResponseKey) => void;
  open: (key: "feedback" | "resonance" | "basis" | "watch") => void;
};

const tones = { up: "up", down: "dn", flat: "flat", missing: "aq-gap" };
function DistributionBar({ stats }: { stats: Distribution }) {
  return (
    <span className="aq-bar" aria-hidden="true">
      {openingKeys.map(
        (key) =>
          stats[key] > 0 && (
            <i key={key} data-move={key} style={{ flex: stats[key] }} />
          ),
      )}
    </span>
  );
}

function DistributionHead({ first }: { first: string }) {
  return (
    <div className="aq-grid aq-columns" aria-hidden="true">
      <span>{first}</span>
      <span>有效 / 样本</span>
      {openingKeys.map((key) => (
        <span key={key}>{openings[key]}</span>
      ))}
      <span>中位涨幅</span>
    </div>
  );
}

function example(rows: Row[], key: Opening) {
  const matches = rows.filter((r) => auctionOpening(r) === key);
  return matches.sort(
    (a, b) =>
      (key === "down"
        ? a.auction_pct - b.auction_pct
        : b.auction_pct - a.auction_pct) ||
      a.instrument_id.localeCompare(b.instrument_id),
  )[0];
}

export function DirectionName({ direction }: { direction: AuctionDirection }) {
  const { group } = direction;
  return (
    <span className="aq-direction">
      <small data-kind={group.kind}>
        {group.kind === "industry"
          ? "行业"
          : direction.attribute
            ? "属性"
            : "题材"}
      </small>
      <b>{group.name}</b>
    </span>
  );
}

function DistributionRow({
  stats,
  rows,
  label,
  filter,
  choose,
  direction,
}: {
  stats: Distribution;
  rows: Row[];
  label: string;
  filter: AuctionFilter;
  choose: Choose;
  direction?: AuctionDirection;
}) {
  const partial = direction && !direction.group.members_complete;
  const scope = direction
    ? label + " " + direction.group.topic_code
    : "昨日" + label;
  const title = direction
    ? scope +
      " · 扶摇成员档案 " +
      direction.group.members_observed_date +
      (partial ? " · 成员不全，仅已确认下界" : "")
    : scope;
  return (
    <div
      className="aq-grid aq-line"
      role="group"
      aria-label={scope + "竞价分布"}
    >
      <button
        className="aq-row-name"
        type="button"
        onClick={() => choose(filter)}
        title={title + " · 查看全部已确认股票"}
        aria-label={scope + "，查看已确认的" + stats.total + "只"}
      >
        {direction ? (
          <>
            <DirectionName direction={direction} />
            <small data-response={direction.response}>
              {responseLabels[direction.response]}
              {stats.count > 0 && " · " + highShare(stats)}
            </small>
          </>
        ) : (
          <>
            <b>{label}</b>
            <small>高开 {highShare(stats)}</small>
          </>
        )}
      </button>
      <button
        type="button"
        className="aq-coverage"
        onClick={() => choose(filter)}
        aria-label={
          scope +
          "，有效" +
          stats.count +
          "只，样本" +
          (partial ? "至少" : "") +
          stats.total +
          "只"
        }
        title={title + " · 样本含无价股"}
      >
        <span>
          <span className="aq-mobile">有效 </span>
          <b>{stats.count}</b> / {partial && "≥"}
          {stats.total}
        </span>
        <DistributionBar stats={stats} />
      </button>
      {openingKeys.map((key) => {
        const stock = example(rows, key);
        const count = openingCount(stats, key);
        const name = stock?.name || stock?.instrument_id;
        return (
          <button
            type="button"
            key={key}
            className="aq-cell"
            disabled={!stock}
            aria-label={
              scope +
              "，" +
              openings[key] +
              (stock ? count + "只，查看名单" : count === "—" ? "待核" : "0只")
            }
            title={
              stock
                ? title +
                  " · " +
                  openings[key] +
                  " " +
                  name +
                  " " +
                  (key === "missing"
                    ? stock.reason || "报价未核验"
                    : percent(stock.auction_pct))
                : undefined
            }
            onClick={() => choose({ ...filter, opening: key })}
          >
            <span>
              <span className="aq-mobile">{openings[key]} </span>
              <b className={tones[key]}>{count}</b>
            </span>
            {stock && <small>{name}</small>}
          </button>
        );
      })}
      <span className="aq-median">
        <span className="aq-mobile">中位</span>
        <Change value={stats.median} />
      </span>
    </div>
  );
}

export default function DeskAuctionOverview({
  sample,
  topics,
  quick,
  eventGap,
  directionGap,
  choose,
  showResponse,
  open,
}: OverviewProps) {
  const { stats, levels } = sample;
  const [section, setSection] = useState("ladder");
  const highest = levels?.find((level) => /^\d+$/.test(level.key));
  const preview = directionPreview(topics?.directions || [], quick);
  const dates = topics?.focusDates || [];
  return (
    <>
      <section className="card aq-sample" data-desk-section="竞价样本">
        <button
          type="button"
          className="aq-universe"
          onClick={() => open("watch")}
        >
          冻结样本 <b>{stats.total} 只</b>
          <ChevronRight size={14} />
        </button>
        <span>
          有效报价{" "}
          <b>
            {stats.count} / {stats.total}
          </b>
        </span>
        <div
          className="aq-breadth"
          role="group"
          aria-label="全部冻结样本的开盘分布"
        >
          {openingKeys.map((key) => (
            <button
              type="button"
              key={key}
              disabled={!stats[key]}
              onClick={() => choose({ opening: key })}
            >
              {openings[key]}
              <b className={tones[key]}>{openingCount(stats, key)}</b>
            </button>
          ))}
          <DistributionBar stats={stats} />
        </div>
        <span>
          中位涨幅{" "}
          <b>
            <Change value={stats.median} />
          </b>
        </span>
        <span>
          竞价成交额 <b>{amount(sample.amount)}</b>
          <small>
            金额有效 {sample.amountCount} / {stats.total}
          </small>
        </span>
        <button type="button" className="link" onClick={() => open("basis")}>
          样本口径与来源
        </button>
      </section>
      <div className="aq-narrow">
        <Seg
          label="竞价分布视角"
          value={section}
          onChange={setSection}
          items={[
            [
              "ladder",
              <>
                昨日梯队
                <small>{highest ? "最高 " + highest.label : "板高待核"}</small>
              </>,
            ],
            [
              "directions",
              <>
                行业与题材
                <small>{directionHint(topics)}</small>
              </>,
            ],
          ]}
        />
      </div>
      <div
        data-active={section}
        className={"aq-overview" + (quick ? " aq-quick" : "")}
      >
        <section className="card aq-panel" data-desk-section="昨日梯队">
          <Head title="昨日梯队 · 今日竞价">
            <button
              type="button"
              className="link"
              onClick={() => open("feedback")}
            >
              板高与反馈 <ArrowUpRight size={14} />
            </button>
          </Head>
          {levels ? (
            <>
              <DistributionHead first="昨日事件" />
              {levels.map((level) => (
                <DistributionRow
                  key={level.key}
                  rows={level.rows}
                  label={level.label}
                  stats={level.stats}
                  filter={{ level: level.key }}
                  choose={choose}
                />
              ))}
              <div className="footnote">
                {!sample.rows.some((r) => r.event) && (
                  <strong>没有可核验的昨日涨停或炸板记录。</strong>
                )}
                点板高看整层，点家数看名单。
                {stats.missing > 0 && "无价含缺报或价幅核验失败，原因见名单。"}
                {!quick &&
                  "高开列举涨幅最高者，低开列举最低者，平开和无价按代码举例。"}
              </div>
            </>
          ) : (
            eventGap
          )}
        </section>
        <section
          className="card aq-panel aq-topics"
          data-desk-section="行业与题材"
        >
          <Head
            title="行业与题材"
            side={
              topics &&
              preview.length > 0 && (
                <div className="aq-responses">
                  <button
                    type="button"
                    disabled={!topics.grouped}
                    onClick={() => showResponse("grouped")}
                  >
                    成组高开 <b>{topics.grouped ?? "—"}</b>
                  </button>
                  <button
                    type="button"
                    disabled={!topics.single}
                    onClick={() => showResponse("single")}
                  >
                    仅一只高开 <b>{topics.single ?? "—"}</b>
                  </button>
                </div>
              )
            }
          >
            <button
              type="button"
              className="link"
              onClick={() => open("resonance")}
            >
              方向与共振 <ArrowUpRight size={14} />
            </button>
          </Head>
          {!topics ? (
            directionGap
          ) : !preview.length ? (
            <Note>
              仅核验到通用属性，暂无其他行业或题材。可在“方向与共振”中查看全部归属。
            </Note>
          ) : (
            <>
              <DistributionHead first="方向 / 响应" />
              {preview.map((d) => (
                <DistributionRow
                  key={d.key}
                  direction={d}
                  label={d.group.name}
                  rows={d.rows}
                  stats={d.stats}
                  filter={{ topic: d.key }}
                  choose={choose}
                />
              ))}
              <div className="footnote">
                <span>
                  组内至少 2 只高开且占有效报价过半，记为成组高开。跨组不累加。
                </span>
                <span>
                  扶摇成员档案 {dates[0]}
                  {dates.length > 1 && " 至 " + dates.at(-1)} · 行业题材覆盖{" "}
                  {topics.focusClassified} / {stats.total} 只
                  {preview.some((d) => !d.group.members_complete) &&
                    " · ≥ 表示成员不全"}
                  {topics.rejected > 0 &&
                    " · 已隔离 " + topics.rejected + " 组"}
                </span>
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}

export function AuctionChecks<K extends string>({
  checks,
  open,
  quick,
}: {
  checks: readonly (readonly [K, string, string])[];
  open: (key: K) => void;
  quick: boolean;
}) {
  return (
    <nav
      className={"card aq-checks" + (quick ? " aq-quick" : "")}
      data-desk-section="终态核对"
      aria-label="终态核对"
    >
      <h3>终态核对</h3>
      {checks.map(([key, title, detail]) => (
        <button
          type="button"
          key={key}
          onClick={() => open(key)}
          data-check={key}
        >
          {key === "close" && <History size={15} />}
          <span>
            <b>{title}</b>
            <small>{detail}</small>
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
    </nav>
  );
}
