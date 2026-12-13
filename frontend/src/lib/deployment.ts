// The API marks the HTML before React starts. Also recognise the existing
// hosted gateway when it serves the static bundle itself.
export const hosted =
  typeof document !== "undefined" &&
  (document.documentElement?.dataset?.hosted === "1" ||
    Boolean(document.querySelector?.('script[src^="/__admr_hosted/entry-"]')));
