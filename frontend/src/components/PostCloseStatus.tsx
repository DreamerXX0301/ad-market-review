import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  CheckCircle2,
  Clock3,
  CircleAlert,
  X,
} from "lucide-react";
import { applyDeferredChanges, useTaskActivity } from "./taskActivity";
import type { Row } from "../lib/api";
import "./PostCloseStatus.css";

function stage(row: Row | null, fallback: string) {
  if (!row) return fallback;
  if (row.status === "queued") return "已排队";
  if (row.status === "running") return "正在核验";
  if (row.status === "failed") return "核验未完成，见任务记录";
  if (row.status === "cancelled") return "已取消";
  if (row.status === "paused") return "已暂停";
  return row.message || "本批未继续，保留上次结果";
}

export default function PostCloseStatus({
  date,
  onLatest,
  onTask,
}: {
  date?: string;
  onLatest?: () => void;
  onTask?: (id: string) => void;
}) {
  const { postClose: info, deferred, error } = useTaskActivity();
  const [expandedDay, expand] = useState<string | null>(null);
  const [hidden, dismiss] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const open = !!info && expandedDay === info.date;
  const checks = info?.checks || {};
  const { probe, dragon, evening, abnormal } = checks;
  const published = info?.published_date;
  const usable = !!published && published === info?.date;
  const day = published?.slice(5).replace("-", "/");
  const stopped = ["failed", "cancelled", "paused", "blocked"].includes(
    info?.status,
  );
  const interrupted = [abnormal, evening, dragon, !usable && probe].find(
    (row) => ["failed", "cancelled", "paused"].includes(row?.status),
  );
  const follow = !!onLatest && !!date && !!published && date < published;
  const key = [
    info?.date,
    info?.root_id,
    info?.status,
    info?.running,
    published,
    ...[probe, dragon, evening, abnormal].map((x) => x && x.id + x.status),
  ].join("-");
  // A short job can finish between polls. Count a missed final slot as
  // a close, but do not fold a reopened 21:00 result again at 21:01.
  const missedFinal =
    info?.scheduled && info.closed && evening?.slot !== "21:00";
  const settled = info?.running ? null : missedFinal ? key + "-closed" : key;
  useLayoutEffect(() => {
    if (settled === null) return;
    if (detail.current?.contains(document.activeElement)) {
      toggle.current?.focus({ preventScroll: true });
    }
    expand(null);
  }, [settled]);
  if (!deferred && (!info || hidden === key)) return null;
  const pendingNotices =
    (evening?.notices_planned ?? 0) - (evening?.notices_checked ?? 0);
  const closeSummary = [
    abnormal?.status === "partial" ? "异动提醒有缺项" : "",
    pendingNotices > 0
      ? "公告待核 " + pendingNotices + " 只"
      : evening?.incomplete_windows
        ? "部分公告待核"
        : evening?.status === "partial"
          ? "晚间部分待核"
          : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const title = !info
    ? "盘后数据有更新"
    : usable
      ? day + " 收盘行情可用"
      : published
        ? "仍显示 " + day + " 收盘"
        : "收盘行情待核";
  const tail = error
    ? "进度暂未刷新"
    : deferred
      ? "保留当前编辑位置"
      : stopped || interrupted
        ? "有未完成项"
        : info?.running
          ? info.current || "后台更新中"
          : info?.closed
            ? closeSummary
              ? "已收尾 · " + closeSummary
              : "今晚已收尾"
            : abnormal?.status === "partial"
              ? closeSummary
              : evening
                ? evening.ready
                  ? evening.slot + " 已检查"
                  : "晚间部分待核"
                : dragon?.ready
                  ? "龙虎榜可看"
                  : dragon
                    ? "龙虎榜待补"
                    : usable
                      ? "已更新"
                      : "今日终值待核";
  const Icon = stopped ? CircleAlert : usable ? CheckCircle2 : Clock3;
  const record =
    (stopped && info?.root_id) ||
    interrupted?.id ||
    (abnormal && abnormal.status !== "succeeded" && abnormal.id) ||
    evening?.id ||
    dragon?.id ||
    info?.root_id ||
    probe?.id;
  const next = info?.closed ? "今晚不再自动请求" : "待本日晚间核验";
  return (
    <section className="post-close" aria-label="盘后更新">
      <div className="post-close-line">
        <div className="post-close-label">
          <Icon
            size={15}
            aria-hidden
            className={usable ? "post-close-ok" : ""}
          />
          <strong>{title}</strong>
          <span>{tail}</span>
        </div>
        <div className="post-close-actions">
          {deferred && (
            <button type="button" onClick={applyDeferredChanges}>
              只更新相关内容
            </button>
          )}
          {follow && (
            <button
              type="button"
              onClick={() => {
                applyDeferredChanges();
                onLatest();
              }}
            >
              跟到最新
            </button>
          )}
          {info && (
            <button
              type="button"
              className="close-details-toggle"
              ref={toggle}
              aria-expanded={open}
              onClick={() => expand(open ? null : info.date)}
            >
              {open ? "收起" : "查看进度"}
              <ChevronDown size={13} aria-hidden />
            </button>
          )}
          {!deferred && !open && (
            <button
              type="button"
              title="本阶段暂时收起"
              aria-label="收起本阶段提示"
              onClick={() => dismiss(key)}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      {open && info && (
        <div className="post-close-detail" ref={detail}>
          <dl>
            <div>
              <dt>收盘行情</dt>
              <dd>
                {usable
                  ? info.date + " 已发布"
                  : stage(probe, "通过正式核验后发布")}
              </dd>
            </div>
            {info.root_id && (
              <div>
                <dt>后续计算</dt>
                <dd>
                  {info.current && info.running ? info.current + " · " : ""}
                  {info.finished}/{info.total} 项已处理
                  {info.board ? " · " + info.board : ""}
                </dd>
              </div>
            )}
            {(info.scheduled || dragon) && (
              <div>
                <dt>龙虎榜</dt>
                <dd>
                  {stage(
                    dragon,
                    info.closed ? "当日待核" : "17:00 起按分项核验",
                  )}
                </dd>
              </div>
            )}
            {(info.scheduled || evening) && (
              <>
                <div>
                  <dt>异动名单</dt>
                  <dd>
                    {evening?.supplier_count != null
                      ? evening.slot + " 供应商名单已核验"
                      : evening
                        ? evening.message
                          ? "供应商名单待核"
                          : stage(evening, next)
                        : next}
                  </dd>
                </div>
                {abnormal && (
                  <div>
                    <dt>异动提醒</dt>
                    <dd>
                      {abnormal.slot} ·{" "}
                      {abnormal.status === "succeeded"
                        ? "触发规则与收盘测算已核对"
                        : abnormal.status === "partial"
                          ? "核对有缺项，可在异动与监管页补核"
                          : stage(abnormal, next)}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>正式监管</dt>
                  <dd>交易所原文未接入，结论待核</dd>
                </div>
                <div>
                  <dt>公司公告</dt>
                  <dd>
                    {evening?.notices_planned != null
                      ? evening.slot +
                        " 已核验 " +
                        evening.notices_checked +
                        "/" +
                        evening.notices_planned +
                        " 只" +
                        (evening.new_or_changed
                          ? " · 新收或更正 " + evening.new_or_changed + " 条"
                          : "") +
                        (evening.notices_fallback
                          ? " · 本批另有 " +
                            evening.notices_fallback +
                            " 只提供同花顺备用标题"
                          : "") +
                        (evening.incomplete_windows ? " · 部分仅有首页" : "")
                      : evening
                        ? stage(evening, next)
                        : info.closed
                          ? "今晚未核验"
                          : "20:00 首查，20:30 补查，21:00 最后一查"}
                    {evening?.notice_issue && " · " + evening.notice_issue}
                    {evening?.fallback_issue && " · " + evening.fallback_issue}
                  </dd>
                </div>
              </>
            )}
          </dl>
          {info.issues?.map((issue: string) => (
            <p key={issue}>{issue}</p>
          ))}
          <div className="post-close-foot">
            <span>
              {follow
                ? "已固定 " + date + "，不会自动跳转"
                : "核验通过后只更新相关内容"}
            </span>
            {record && onTask && (
              <button type="button" onClick={() => onTask(record)}>
                任务记录
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                expand(null);
                toggle.current?.focus({ preventScroll: true });
              }}
            >
              先看盘
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
