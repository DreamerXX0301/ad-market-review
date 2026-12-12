export function mainlineHref(link: {
  date: string;
  slot: string;
  snapshotId: string;
  topic: string;
  round: string;
  kind: string;
}) {
  return `#intraday?${new URLSearchParams({
    date: link.date,
    mainline_date: link.date,
    slot: link.slot,
    snapshot_id: link.snapshotId,
    topic: link.topic,
    round_id: link.round,
    event: link.kind,
  })}`;
}
