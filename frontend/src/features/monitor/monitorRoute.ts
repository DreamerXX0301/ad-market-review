/** Monitor filters belong to this history entry, alongside its hash route. */
export function monitorRouteParams(hash: string) {
  return new URLSearchParams(
    hash.startsWith("#monitor?") ? hash.slice("#monitor?".length) : "",
  );
}

export function monitorHash(params: URLSearchParams) {
  const query = params.toString();
  return query ? `#monitor?${query}` : "#monitor";
}

export function migrateMonitorUrl(url: URL) {
  const onMonitor = url.hash.split("?")[0] === "#monitor";
  const params = monitorRouteParams(url.hash);
  let changed = false;
  for (const key of ["date", "stock", "type", "view", "period"]) {
    const legacy = `monitor_${key}`;
    const value = url.searchParams.get(legacy);
    if (value === null) continue;
    if (onMonitor && !params.has(key)) params.set(key, value);
    url.searchParams.delete(legacy);
    changed = true;
  }
  if (onMonitor && changed) url.hash = monitorHash(params);
  return changed;
}
