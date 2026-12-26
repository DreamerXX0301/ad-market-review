import {
  ChevronDown,
  ExternalLink,
  FileText,
  Newspaper,
  Flame,
} from "lucide-react";
import { useState } from "react";
import type { Row } from "../../lib/api";
import { LocalSource, Collect, State, type Read } from "./LocalSource";
import { stamp } from "./review";

function PageLink({ href, label = "原文" }: { href?: string; label?: string }) {
  return href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {label} <ExternalLink size={11} />
    </a>
  ) : null;
}

export function StoryList({
  read,
  kind,
}: {
  read: Read;
  kind: "notices" | "timeline";
}) {
  const section = read.data?.sections?.[kind];
  const [count, show] = useState(4);
  const items: Row[] = section?.items || [];
  const notice = kind === "notices";
  return (
    <div className="stock-stories">
      <div className="source-head">
        <strong>
          {notice ? <FileText size={14} /> : <Newspaper size={14} />}
          {notice ? "公告解读" : "个股新闻"}
          {section && <small>{items.length}</small>}
        </strong>
        <Collect read={read} action={kind}>
          {section ? "更新" : notice ? "查近期公告" : "查最新消息"}
        </Collect>
      </div>
      <div className="source-meta">
        同花顺 ·{" "}
        {section
          ? stamp(section.fetched_at_ms).slice(0, 16) + " 采集"
          : "最新资料"}{" "}
        · 独立于观察日
      </div>
      <State read={read} parts={[kind]} />
      {section && !items.length && <small>该范围未返回记录</small>}
      {items.slice(0, count).map((row) => (
        <details className="stock-story" key={row.id}>
          <summary>
            <time title={row.date || stamp(row.time)}>
              {notice
                ? row.date?.slice(5, 10) || "—"
                : stamp(row.time).slice(5, 10)}
            </time>
            <span>{row.title}</span>
            {row.detail && <b>解读</b>}
          </summary>
          <div>
            <div className="source-meta">
              {notice ? row.date || "日期未知" : stamp(row.time)} {row.source}
              <PageLink href={row.url} />
            </div>
            {notice ? (
              row.detail ? (
                <>
                  {row.detail.paragraphs?.length ? (
                    row.detail.paragraphs.map((p: Row, i: number) => (
                      <div key={i}>
                        {p.title && <b>{p.title}</b>}
                        {p.content && <p>{p.content}</p>}
                      </div>
                    ))
                  ) : (
                    <p>来源未提供可展示的解读。</p>
                  )}
                  <small>
                    解读采集于 {stamp(row.detail.fetched_at_ms)} ·
                    以公司原公告为准
                  </small>
                </>
              ) : (
                <Collect read={read} action="notice_detail" item={row.id}>
                  获取这份公告的解读
                </Collect>
              )
            ) : (
              <p>{row.summary || "暂无摘要，可查看原文。"}</p>
            )}
          </div>
        </details>
      ))}
      <div className="source-tail">
        {items.length > count ? (
          <button
            className="source-action"
            type="button"
            onClick={() => show(count + 10)}
          >
            再看 {Math.min(10, items.length - count)} 条
          </button>
        ) : (
          section?.more && (
            <Collect
              read={read}
              action={notice ? "notice_more" : "timeline_more"}
            >
              获取更早记录
            </Collect>
          )
        )}
        {count > 4 && (
          <button
            className="source-action"
            type="button"
            onClick={() => show(4)}
          >
            收起
          </button>
        )}
      </div>
      {section?.warning && <small>{section.warning}</small>}
    </div>
  );
}

export function StockStories({ symbol }: { symbol: string }) {
  return (
    <LocalSource scope="current" symbol={symbol}>
      {(read) => (
        <>
          <StoryList read={read} kind="notices" />
          <StoryList read={read} kind="timeline" />
        </>
      )}
    </LocalSource>
  );
}

export function CurrentTopics({
  updated,
  day,
}: {
  updated: () => void;
  day: string;
}) {
  return (
    <LocalSource scope="feed" updated={updated}>
      {(read) => <TopicPanel day={day} read={read} />}
    </LocalSource>
  );
}

export function TopicPanel({ day, read }: { day: string; read: Read }) {
  const [all, expand] = useState(false);
  const topics = read.data?.sections?.topics;
  const flash = read.data?.sections?.flash;
  const items: Row[] = topics?.items || [];
  const collected = stamp(topics?.fetched_at_ms || flash?.fetched_at_ms);
  const sameDay = collected.slice(0, 10) === day;
  const limit = sameDay ? 4 : 0;
  const canToggle = items.length > limit;
  const canFetchMore = topics?.more && (all || (sameDay && !canToggle));
  return (
    <section className="card current-news" aria-label="最新专题">
      <div className="source-head">
        <strong>
          <Flame size={16} />
          {sameDay ? "热门专题" : "最新专题"}
        </strong>
        <span className="source-meta">
          同花顺 · {collected === "—" ? "最新资料" : collected.slice(5, 16)}
        </span>
      </div>
      {items.length > 0 && (all || sameDay) && (
        <ol>
          {items.slice(0, all ? undefined : limit).map((row) => (
            <li key={row.id}>
              <span className="topic-label" data-pinned={!!row.pinned}>
                {row.pinned ? "置顶" : row.important ? "重点" : "专题"}
              </span>
              {row.url ? (
                <PageLink href={row.url} label={row.title} />
              ) : (
                <span>{row.title}</span>
              )}
            </li>
          ))}
        </ol>
      )}
      {(canToggle || canFetchMore) && (
        <div className="topic-controls">
          {canToggle && (
            <button
              type="button"
              className="source-action topic-toggle"
              aria-expanded={all}
              onClick={() => expand(!all)}
            >
              {all
                ? "收起专题"
                : sameDay
                  ? "查看其余 " + (items.length - limit) + " 项"
                  : "查看最新 " + items.length + " 项 · 独立于观察日"}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
          {canFetchMore && (
            <Collect read={read} action="topic_more">
              获取更多专题
            </Collect>
          )}
        </div>
      )}
      <details className="source-sub">
        <summary>
          <ChevronDown size={14} aria-hidden="true" />
          快讯收录{flash && <span>本机 {flash.items.length} 条</span>}
        </summary>
        <p>
          快讯按发布时间归档，可跨日搜索。
          {!sameDay && items.length > 0 && "最新专题独立于观察日 " + day + "。"}
        </p>
        <div className="source-tail">
          <Collect read={read} action="feed">
            {flash ? "续收快讯并更新专题" : "收取快讯和专题"}
          </Collect>
          {flash?.more && (
            <Collect read={read} action="flash_more">
              获取更早快讯
            </Collect>
          )}
        </div>
        {flash?.warning && <small>{flash.warning}</small>}
      </details>
      <State read={read} parts={["flash", "topics"]} />
    </section>
  );
}

const comparableText = (value?: string) =>
  (value || "").normalize("NFKC").replace(/\s+/g, "");

export function FlashBody({ item }: { item: Row }) {
  if (item.source !== "同花顺快讯") return null;
  if (item.article)
    return comparableText(item.article) !== comparableText(item.summary) ? (
      <p className="flash-article">{item.article}</p>
    ) : null;
  return (
    <LocalSource scope="feed" section="flash">
      {(read) => {
        const stored: Row | undefined = read.data?.sections.flash?.items.find(
          (r: Row) =>
            r.id === item.id &&
            r.title.slice(0, 350) === item.title &&
            r.url === item.url,
        );
        if (!stored?.can_open) return null;
        return (
          <div className="source-tail">
            {stored.has_detail ? (
              <span>本机已补收正文，按实际采集时间展示。</span>
            ) : (
              <Collect read={read} action="article" item={item.id}>
                补收这条快讯正文
              </Collect>
            )}
            <State read={read} parts={["flash"]} />
          </div>
        );
      }}
    </LocalSource>
  );
}
