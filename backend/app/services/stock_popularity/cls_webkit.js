// macOS JavaScript for Automation. Render the public page in a private WKWebView.
// Only the stock list leaves this process. No window or Safari session is used.
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("WebKit");

function run(argv) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
  const config = $.WKWebViewConfiguration.alloc.init;
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore;
  const view = $.WKWebView.alloc.initWithFrameConfiguration(
    $.NSMakeRect(0, 0, 1000, 1200), config
  );
  const url = argv[0];
  view.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(url)));

  // The public page can display the container and skeleton rows before the
  // actual list. Observe this same page only, within the 22 s process limit.
  const loop = $.NSRunLoop.currentRunLoop;
  const deadline = Date.now() + 18000;
  const query = "Array.from(document.querySelectorAll('.hot-list-box'), box => box.outerHTML).join('')";
  const ready = "Array.from(document.querySelectorAll('.hot-list-box > .hot-list-item')).filter(row => " +
    "row.querySelector('.hot-number')?.textContent.trim() && " +
    "row.querySelector('.hot-list-right-box > .openapp[data-openapplink] .w-46p')?.textContent.trim()).length >= 30";
  let html = "";
  let pending = false;
  let partial = false;
  function read(value) {
    pending = false;
    const result = ObjC.unwrap(value);
    if (typeof result !== "string" || !result.length) return;
    if (ObjC.unwrap(view.URL.absoluteString).split(/[?#]/)[0] === url) html = result;
  }
  // During the final pass keep the latest snapshot, including a genuine
  // short list. An empty container must not end this wait early.
  while (Date.now() < deadline && (!html || partial)) {
    loop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25));
    if (!pending && (!html || partial) && Date.now() < deadline) {
      pending = true;
      partial = deadline - Date.now() < 1500;
      const script = partial ? query : ready + " ? " + query + " : ''";
      view.evaluateJavaScriptCompletionHandler(script, read);
    }
  }
  view.stopLoading;
  return html;
}
