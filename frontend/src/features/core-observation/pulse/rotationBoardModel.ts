import type { Member, Topic } from "./model";

export type BoardSelection = {
  date: string;
  slot: string;
  code: string;
  name: string;
  chart?: boolean;
  origin?: "大盘回顾";
  ranking?: {
    metric: string;
    span: number;
    label: string;
    value: string;
    rank: number;
  };
};

export function boardDates(selection: BoardSelection, dates: string[]) {
  const closed = selection.slot === "close";
  const eligible = dates
    .filter((d) => d < selection.date || (closed && d === selection.date))
    .sort();
  const last = eligible.at(-1);
  return {
    dates: eligible,
    date: closed && last !== selection.date ? undefined : last,
  };
}

export function boardMatches(t: Topic, selected: BoardSelection) {
  return (
    t.date === selected.date &&
    t.slot === selected.slot &&
    t.code === selected.code &&
    (!t.signal || t.signal.code === selected.code)
  );
}

export function rankedMembers(
  topic: Topic | undefined,
  sort: "p" | "amount" | "ret20",
) {
  if (
    !topic?.known ||
    topic.signal?.total == null ||
    !topic.memberDate ||
    topic.memberDate > topic.date
  )
    return [];
  // Topic evidence can include stocks mentioned in a news item outside the constituent list.
  return (topic.rows || [])
    .filter((row) => row.outside === false)
    .sort((a: Member, b: Member) => {
      const x = a[sort],
        y = b[sort];
      if (x == null || y == null)
        return x === y ? a.id.localeCompare(b.id) : x == null ? 1 : -1;
      return y - x || a.id.localeCompare(b.id);
    });
}
