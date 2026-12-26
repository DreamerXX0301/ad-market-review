import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { calendarImportance } from "../market/newsPresentation";
import { newsEvidence, type dailySchedule, type NewsRow } from "./DeskNewsData";
import { NewsSectorLinks, type LinkProps } from "./NewsSectorLinks";
import { archiveMatch } from "./ArchiveMatch";
import {
  EventDetails,
  EventState,
  MoveTag,
  NewsDetails,
  type NewsReading,
} from "./DeskNewsDetails";

function marked(text: string, terms: string[]) {
  if (!terms.length) return text;
  const pieces: ReactNode[] = [];
  const lower = text.toLowerCase();
  let start = 0;
  while (start < text.length) {
    let next = -1,
      length = 0;
    for (const term of terms) {
      const at = lower.indexOf(term, start);
      if (
        at >= 0 &&
        (next < 0 || at < next || (at === next && term.length > length))
      ) {
        next = at;
        length = term.length;
      }
    }
    if (next < 0) break;
    pieces.push(
      text.slice(start, next),
      <mark key={next}>{text.slice(next, next + length)}</mark>,
    );
    start = next + length;
  }
  pieces.push(text.slice(start));
  return pieces;
}

export function searchKey(event: KeyboardEvent) {
  if (
    event.nativeEvent.isComposing ||
    !(event.target instanceof HTMLInputElement)
  )
    return;
  if (event.key !== "Enter" && event.key !== "ArrowDown") return;
  const first = event.currentTarget
    .closest("section")
    ?.querySelector<HTMLButtonElement>("[data-news-item]");
  if (first) {
    event.preventDefault();
    const group = first.closest("details");
    if (group) group.open = true;
    first.focus();
  }
}

type RowControl = {
  expanded: boolean;
  select: (key: string | null) => void;
  tabStop: boolean;
};

// Only one stop on the Tab path for a long stream. Arrow keys follow the
// open reading, while Tab still reaches the original, AI and stock links.
function InlineItem({
  itemKey,
  expanded,
  select,
  tabStop,
  title,
  beside,
  children,
  kind,
}: RowControl & {
  itemKey: string;
  title: ReactNode;
  beside?: ReactNode;
  children: ReactNode;
  kind: "news" | "event";
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (expanded)
      button.current?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (
      beside &&
      event.key === "ArrowRight" &&
      event.target === button.current
    ) {
      event.preventDefault();
      event.currentTarget
        .querySelector<HTMLButtonElement>("[data-news-sector]")
        ?.focus();
      return;
    }
    if (
      beside &&
      event.key === "ArrowLeft" &&
      event.target instanceof Element &&
      event.target.closest("[data-news-sector]")
    ) {
      event.preventDefault();
      button.current?.focus();
      return;
    }
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      select(null);
      button.current?.focus();
      return;
    }
    if (
      event.target !== button.current ||
      !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
    )
      return;
    const list = event.currentTarget.closest(".news-stream");
    if (!list) return;
    const buttons = [
      ...list.querySelectorAll<HTMLButtonElement>("[data-news-item]"),
    ].filter((row) => !row.closest("details:not([open])"));
    const current = buttons.indexOf(button.current!);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : current + (event.key === "ArrowUp" ? -1 : 1);
    event.preventDefault();
    const target = buttons[next];
    if (!target) return;
    if (expanded) select(target.dataset.newsItem!);
    target.focus();
  }

  return (
    <article
      className={beside ? "news-entry has-sector" : "news-entry"}
      onKeyDown={navigate}
    >
      <button
        type="button"
        ref={button}
        className={kind === "news" ? "newsrow" : "news-event"}
        data-news-item={itemKey}
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        tabIndex={tabStop || expanded ? 0 : -1}
        onClick={() => select(expanded ? null : itemKey)}
      >
        {title}
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {beside}
      {expanded && <div id={id}>{children}</div>}
    </article>
  );
}

function Headline({
  row,
  terms,
  showSource,
}: {
  row: NewsRow;
  terms: string[];
  showSource: boolean;
}) {
  const { category, item, time } = row;
  const overnight = time.length === 19;
  const extra = terms.length
    ? newsEvidence(row)
        .filter(({ value }) =>
          terms.some(
            (term) =>
              !item.title.toLowerCase().includes(term) &&
              value.toLowerCase().includes(term),
          ),
        )
        .map(({ label, value }) =>
          label === "摘要" && value.length > 80
            ? "摘要含关键词，展开查看"
            : label + " · " + value,
        )
    : [];
  return (
    <>
      <time className="mono" dateTime={item.published_at}>
        {overnight && <span>{time.slice(0, 10)}</span>}
        {overnight ? time.slice(11) : time}
      </time>
      <span className="tag news-category" data-news-tone={category.tone}>
        {category.label}
      </span>
      <span className="news-headline">
        {category.importance ? (
          <span className="tag amber" title={category.importance.reason}>
            {category.importance.label}
          </span>
        ) : (
          row.featured && <span className="tag blue">精选</span>
        )}
        {row.capture && (row.capture.late || row.capture.recovered) && (
          <span
            className="tag news-received"
            title={
              "实际留存 " +
              row.capture.archived_at.slice(0, 19).replace("T", " ")
            }
          >
            {row.capture.late &&
              row.capture.archived_at.slice(5, 10).replace("-", "/") + " "}
            {row.capture.archived_at.slice(11, 16)}{" "}
            {row.capture.recovered ? "补收" : "事后收录"}
          </span>
        )}
        {category.move && <MoveTag move={category.move} />}
        <span>
          {row.searchHit
            ? archiveMatch(item.title, row.searchHit.term)
            : marked(item.title, terms)}
        </span>
        {row.searchHit &&
          (row.searchHit.link ? (
            <small>
              仅关联标签命中 ·{" "}
              {archiveMatch(row.searchHit.link, row.searchHit.term)}
            </small>
          ) : (
            <span className="archive-count">{row.searchHit.count} 次</span>
          ))}
        {(showSource || extra.length > 0) && (
          <small>
            {marked(
              [...(showSource ? [item.source] : []), ...extra].join("　"),
              terms,
            )}
          </small>
        )}
      </span>
    </>
  );
}

// Changing the open story should update just the affected rows, not format
// every title in the window again on each arrow key.
export const NewsListItem = memo(function NewsListItem({
  row,
  terms,
  showSource,
  reading,
  sectorLinks,
  quoteDate,
  chooseSector,
  ...control
}: RowControl &
  LinkProps & {
    row: NewsRow;
    terms: string[];
    showSource: boolean;
    reading: NewsReading;
  }) {
  return (
    <InlineItem
      kind="news"
      itemKey={row.key}
      {...control}
      beside={
        sectorLinks?.length ? (
          <NewsSectorLinks
            rowKey={row.key}
            active={control.expanded || control.tabStop}
            sectorLinks={sectorLinks}
            quoteDate={quoteDate}
            chooseSector={chooseSector}
          />
        ) : undefined
      }
      title={<Headline row={row} terms={terms} showSource={showSource} />}
    >
      <NewsDetails row={row} reading={reading} />
    </InlineItem>
  );
});

export function Agenda({
  reading,
  result,
}: {
  reading: NewsReading;
  result: ReturnType<typeof dailySchedule>;
}) {
  const [open, select] = useState<string | null>(() =>
    reading.returnKey?.startsWith("event:") ? reading.returnKey.slice(6) : null,
  );
  const { labels } = reading;
  return (
    <div
      className="news-stream news-agenda"
      role="region"
      aria-label="分日安排"
    >
      {result.groups.map((group) => (
        <details className="news-day" key={group.date} open>
          <summary>
            <time dateTime={group.date}>
              {group.date} {group.weekday}
            </time>
            <span className="meta">{group.items.length} 项</span>
            <span className="news-day-label">
              {group.source && (
                <span>{marked(group.source, result.terms)}</span>
              )}
              {group.status && (
                <EventState status={group.status} labels={labels} />
              )}
            </span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          {group.items.map((item) => {
            const mark = calendarImportance(item);
            const itemKey = JSON.stringify([item.source, item.id]);
            return (
              <InlineItem
                key={itemKey}
                kind="event"
                itemKey={itemKey}
                tabStop
                expanded={open === itemKey}
                select={select}
                title={
                  <>
                    <span className="news-headline">
                      {marked(item.title, result.terms)}
                      {(!group.status || !group.source) && (
                        <small>
                          {!group.source && marked(item.source, result.terms)}
                          {!group.source && !group.status && " · "}
                          {!group.status && (
                            <EventState status={item.status} labels={labels} />
                          )}
                        </small>
                      )}
                    </span>
                    {mark && (
                      <span className="tag amber" title={mark.reason}>
                        {mark.label}
                      </span>
                    )}
                  </>
                }
              >
                <EventDetails event={item} reading={reading} />
              </InlineItem>
            );
          })}
        </details>
      ))}
    </div>
  );
}
