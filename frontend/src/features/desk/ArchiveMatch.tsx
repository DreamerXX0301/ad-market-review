import type { ReactNode } from "react";

const fold = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s/gu, "");

// Keep offsets into the original title when matching "6 G" against "６Ｇ".
export function archiveMatch(value: string, term: string): ReactNode {
  const key = fold(term);
  if (!key) return value;
  let text = "",
    position = 0;
  const starts: number[] = [],
    ends: number[] = [];
  for (const char of value) {
    const folded = fold(char);
    for (let i = 0; i < folded.length; i++) {
      starts.push(position);
      ends.push(position + char.length);
    }
    text += folded;
    position += char.length;
  }
  const pieces: ReactNode[] = [];
  let from = 0,
    original = 0;
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, from)) {
    from = at + key.length;
    if (starts[at] < original) continue;
    pieces.push(
      value.slice(original, starts[at]),
      <mark key={at}>{value.slice(starts[at], ends[from - 1])}</mark>,
    );
    original = ends[from - 1];
  }
  return pieces.length ? [...pieces, value.slice(original)] : value;
}
