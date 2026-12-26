// A tab may still hold a previous build's dynamic import URLs. Only a failed
// visible import should check the entry document. Never replay an API write.
let edited = false;
function markEdited() {
  edited = true;
}
if (typeof document !== "undefined") {
  for (const event of ["input", "change"]) {
    document.addEventListener(event, markEdited, { capture: true, once: true });
  }
}

const cooldown = "admr:module-reload";
const entrySelector = 'script[type="module"][src^="/assets/index-"]';
function entry(doc: Document) {
  const path = doc.querySelector(entrySelector)?.getAttribute("src");
  return path && /^\/assets\/index-[\w-]+\.js$/.test(path) ? path : null;
}

let checking: Promise<boolean> | undefined;
async function versionChanged() {
  const current = entry(document);
  if (!current) return false;
  const response = await fetch("/", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("text/html")
  )
    return false;
  const next = entry(
    new DOMParser().parseFromString(await response.text(), "text/html"),
  );
  return Boolean(next && current !== next);
}

// When in doubt, leave the manual action available. Even a retained page
// that is no longer visible may contain a draft.
export async function recoverModule(isVisible: () => boolean) {
  try {
    const url = location.href;
    if (!isVisible()) return;
    checking ??= versionChanged().finally(() => {
      checking = undefined;
    });
    if (!(await checking) || location.href !== url || !isVisible()) return;
    if (
      edited ||
      document.visibilityState !== "visible" ||
      document.querySelector(
        '[role="dialog"], dialog[open], [aria-modal="true"]',
      )
    )
      return;
    const last = Number(sessionStorage.getItem(cooldown));
    const now = Date.now();
    if (now - last < 60_000) return;
    sessionStorage.setItem(cooldown, String(now));
    location.reload();
  } catch {
    // Offline, storage denied, or unable to identify the new build.
  }
}
