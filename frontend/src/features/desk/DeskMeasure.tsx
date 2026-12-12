import DatePicker from "../../components/DatePicker";
import type { chartRangeStats } from "../../components/chartRangeStats";
import { amount, compactQuantity, num, percent, tone } from "../../lib/format";

export default function DeskMeasure({
  dates,
  start,
  end,
  invalid,
  stats,
  basis,
  unit,
  chooseStart,
  chooseEnd,
  showPlot,
  restart,
  close,
}: {
  dates: string[];
  start?: string;
  end?: string;
  invalid?: boolean;
  stats: ReturnType<typeof chartRangeStats>;
  basis: string;
  unit: string;
  chooseStart: (day: string) => void;
  chooseEnd: (day: string) => void;
  showPlot: () => void;
  restart: () => void;
  close: () => void;
}) {
  return (
    <div className="desk-tool-stack desk-range-panel">
      <p>
        在主图拖选区间、点两根完整 K 线，或直接选择起止日。可先选较晚的一日。
      </p>
      <div className="desk-range-dates">
        <div className="desk-tool-field">
          <span>起点</span>
          <DatePicker
            value={start || ""}
            allowedDates={dates}
            onChange={chooseStart}
            ariaLabel="测量起点"
            title="选择测量起点"
            placeholder="选择起点"
            compact
          />
        </div>
        <div className="desk-tool-field">
          <span>终点</span>
          <DatePicker
            value={end || ""}
            allowedDates={dates.filter((date) => date !== start)}
            onChange={chooseEnd}
            disabled={!start}
            ariaLabel="测量终点"
            title="选择测量终点"
            placeholder="选择终点"
            compact
          />
        </div>
      </div>
      {stats ? (
        <div
          className="desk-tool-stack"
          role="status"
          aria-label="区间测量结果"
        >
          <div className="desk-tool-source">
            <p>区间收盘涨跌幅</p>
            <strong className={tone(stats.change.value)}>
              {percent(stats.change.value)}
            </strong>
            <small>
              {stats.start} 至 {stats.end} · {basis}
            </small>
          </div>
          <dl>
            {[
              ["实际报价", stats.count + " 根"],
              ["相隔交易日", num(stats.sessions, 0)],
              ["最高", num(stats.high)],
              ["最低", num(stats.low)],
              ["合计量", compactQuantity(stats.volume, unit)],
              ["合计额", amount(stats.turnover)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {stats.gaps && (
            <p>区间存在缺失或不完整报价，最高、最低和合计量额待核验。</p>
          )}
          {stats.change.value == null && <p>{stats.change.reason}</p>}
        </div>
      ) : invalid ? (
        <p role="status">请选择两根不同的已完成 K 线。</p>
      ) : (
        <p>主图和副图共用相同的起止日。</p>
      )}
      <div className="desk-range-actions">
        <button className="btn small" type="button" onClick={showPlot}>
          查看图表
        </button>
        <button className="btn small" type="button" onClick={restart}>
          重选
        </button>
        <button className="btn small" type="button" onClick={close}>
          退出测量
        </button>
      </div>
    </div>
  );
}
