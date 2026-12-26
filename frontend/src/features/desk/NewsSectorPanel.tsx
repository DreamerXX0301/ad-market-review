import { useState } from "react";
import {
  ChartCandlestick,
  ChartNoAxesCombined,
  List,
  ListFilter,
} from "lucide-react";
import { ErrorBox } from "../../components/UI";
import { useApi } from "../../lib/api";
import SectorChartDialog from "../market/SectorChartDialog";
import SectorMembersDialog, {
  type SectorMemberStockCallback,
} from "../sector/SectorMembersDialog";
import { Sheet } from "./DeskControls";
import { SectorPlot } from "./DeskSectorChart";
import { Change, Seg } from "./Prototype";
import type { Directory, Match } from "./newsSectors";
import NewsSectorStocks from "./NewsSectorStocks";
import type { Movers } from "./newsSectorScreen";

type Props = {
  items: Match[];
  initial: string;
  directory: Directory;
  close: () => void;
  reloadDirectory: () => void;
  onStock: SectorMemberStockCallback;
  businessDate?: string;
  publishedDates?: string[];
};

type Detail = { view: "chart" | "members"; date: string };
export default function NewsSectorPanel({
  items,
  initial,
  directory,
  onStock,
  businessDate,
  publishedDates,
  close,
  reloadDirectory,
}: Props) {
  const [selected, pick] = useState(initial);
  const [view, switchView] = useState<"stocks" | "trend">("stocks");
  const [detail, open] = useState<Detail | null>(null);
  const item = items.find((s) => s.topic_code === selected) ?? items[0];
  const { as_of: date, snapshot_id: head } = directory;
  const { topic_code: code, name } = item;
  const result = useApi<Movers>(
    "/market/news-events/sector-moves?" +
      new URLSearchParams({ date, topic_code: code, snapshot_id: head }),
  );
  const data = result.data;
  const valid =
    data &&
    data.version === "news-sector-moves-v1" &&
    data.topic_code === code &&
    data.snapshot_id === head &&
    data.date === date &&
    Array.isArray(data.stocks);
  const kind = item.kind === "industry" ? "行业" : "概念";
  const context =
    "消息对照 · " +
    item.via +
    "「" +
    item.term +
    "」 · " +
    kind +
    "指数 " +
    code;
  const chart = (day = date) => open({ view: "chart", date: day });
  const members = (day = date) => open({ view: "members", date: day });
  const back = () => open(null);
  if (detail?.view === "chart")
    return (
      <SectorChartDialog
        date={detail.date}
        topic={{ topicCode: code, name, proxy: false, notice: context }}
        onMembers={members}
        onClose={back}
      />
    );
  if (detail?.view === "members")
    return (
      <SectorMembersDialog
        date={detail.date}
        topic={{ ...item, topic_id: "fuyao-" + code }}
        initialScope="historical"
        businessDate={businessDate}
        publishedDates={publishedDates}
        contextNotice={context}
        onStock={onStock}
        onChart={chart}
        onClose={back}
      />
    );
  return (
    <Sheet
      title={name + " · 板块行情"}
      close={close}
      back="返回快讯"
      classes="news-sector-sheet"
    >
      <div className="news-board-top">
        <div className="news-board-identity">
          {items.length > 1 ? (
            <div
              role="group"
              aria-label="切换关联板块"
              className="news-board-options"
            >
              {items.map((s) => (
                <button
                  type="button"
                  key={s.topic_code}
                  aria-pressed={code === s.topic_code}
                  onClick={() => pick(s.topic_code)}
                >
                  {s.name} <Change value={s.change_pct} />
                </button>
              ))}
            </div>
          ) : (
            <div className="news-board-heading">
              <Change value={item.change_pct} />
              <span className="meta">{kind}指数</span>
            </div>
          )}
          <div className="meta">
            {date} 收盘 · 同花顺 {code} · {item.via}「{item.term}」
          </div>
        </div>
        <div className="news-board-actions">
          <button type="button" className="btn" onClick={() => chart()}>
            <ChartCandlestick size={15} />
            板块 K 线
          </button>
          <button type="button" className="btn" onClick={() => members()}>
            <List size={15} />
            全部成分股
          </button>
        </div>
      </div>
      {item.change_pct === null && (
        <div className="meta">
          {directory.reason || "该板块在观察日的指数涨跌幅未核验。"}
        </div>
      )}
      <div className="news-board-modes">
        <Seg
          label="查看板块"
          value={view}
          onChange={switchView}
          items={[
            [
              "stocks",
              <>
                <ListFilter size={15} />
                成分股筛选
              </>,
            ],
            [
              "trend",
              <>
                <ChartNoAxesCombined size={15} />
                行情走势
              </>,
            ],
          ]}
        />
        {view === "stocks" && valid && data.members != null && (
          <span className="meta">
            成员采集于 {data.membership_observed_date} ·{" "}
            {data.members_complete ? "共" : "已知"} {data.members} 只
          </span>
        )}
      </div>
      {view === "trend" && (
        <SectorPlot
          key={code}
          id={code}
          name={name}
          date={date}
          head={head}
          open={() => chart()}
        />
      )}
      <div className="news-board-moves" hidden={view !== "stocks"}>
        {result.error ? (
          <ErrorBox
            message={result.error}
            retry={result.errorStatus === 409 ? reloadDirectory : result.reload}
          />
        ) : valid ? (
          data.reason ? (
            <p className="meta" role="status">
              {data.reason}
            </p>
          ) : (
            <NewsSectorStocks
              key={code}
              data={data}
              name={name}
              onStock={onStock}
            />
          )
        ) : result.loading || !data ? (
          <div className="ns-loading" role="status">
            <span>正在核对{name}的成分股、区间涨幅和涨停记录…</span>
            <div aria-hidden="true" />
          </div>
        ) : (
          <ErrorBox
            message="板块或行情版本已变化，请重新核验。"
            retry={reloadDirectory}
          />
        )}
      </div>
    </Sheet>
  );
}
