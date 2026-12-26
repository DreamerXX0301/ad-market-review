"""Disposable desk and rotation views, verified at the requested observation time.

Only the idle worker writes to disk. Readers use the ordinary calculation
on a miss. Bump FORMAT when a projection or its semantics change.
"""
from dataclasses import replace
from datetime import datetime
from os.path import isabs, join
from sqlite3 import OperationalError

from app.core import connect, digest, published_dir
from app.services import pane_read_cache
from app.services.chart_read_cache import ChartReadCache
from app.services.market_supplement import load_supplement_with_fingerprint, verified_supplement_fingerprint

from . import book, cohort, desk, detail, reasons, rotation, sources, trial

FORMAT = "pulse-dashboard-v5"
MAX_FILES = 2048
# An optional extension. Older blocks remain valid for mainline navigation.
_HAND = "market-quotes-v1"
# Separate from the mainline. Its additional pool evidence must never slow
# down or invalidate date changes, quotes or intraday requests.
_CROWD = "close-crowd-v1"
_CACHE_ERRORS = (*sources.ERRORS, OperationalError, RuntimeError)
# API only. A small set of recently visited views bridges publication and
# the worker's next idle pass. Never retain whole books or mutable responses.
_recent = ChartReadCache(entries=12, bytes_limit=8 * 1024 * 1024)


def _token(day, slot, rows, supplement, captures):
    return digest((FORMAT, day, slot, rows, supplement, captures))


def _prefix(slot, *, replay=False):
    if replay and slot == "close":
        return sources.SLOTS[:-1]
    return () if slot == "close" else sources.SLOTS[:sources.SLOTS.index(slot) + 1]


def _supplement(dates):
    return verified_supplement_fingerprint(None, dates=tuple(dates), fields=("sector_index_history",))


def _current_token(day, slot, now, *, replay=False):
    # Never even select today's close when looking at an earlier time.
    closed = slot == "close"
    cutoff = now if closed else min(now, sources.source.opening(day))
    captures = {}
    with connect() as db:
        db.execute("BEGIN")
        rows = sources.close_rows(day, cutoff, include=closed, connection=db)
        if not rows:
            return None
        for key in _prefix(slot, replay=replay):
            pair = sources.capture_row(day, key, now, connection=db)
            if pair is not None:
                captures[key] = pair[1]
    supplement = _supplement(row["trade_date"] for row in rows)
    if not supplement:
        return None
    return _token(day, slot, [tuple(row) for row in rows], supplement, captures)


def _files_match(records):
    if not isinstance(records, dict) or not 0 < len(records) <= MAX_FILES:
        return False
    root = str(published_dir())
    files = {}
    for name, stamp in records.items():
        if not name or isabs(name):
            return False
        # unchanged() rejects '..', symlinked parents and non-regular files.
        files[join(root, name)] = tuple(stamp)
    return sources._valid(files)


def _name(slot, span):
    return slot if span == 1 else f"{slot}-{span}"


def _board_name(slot, code):
    return f"{slot}-board-{digest(code)[:16]}"


def _lookup(day, slot, now, span=1, code=None, *, main=False, crowd=False):
    try:
        if not sources._day(day) or day > now.date().isoformat() or span not in rotation.PERIODS:
            return None
        if slot == "latest":
            slot = next(reversed(sources.available(day, now)), None)
        if slot not in sources.SLOTS or (span != 1 and slot != "close"):
            return None
        name = _name(slot, span) if not code else _board_name(slot, code)
        if main:
            name = slot + "-main"
        elif crowd:
            name = _CROWD
        path = pane_read_cache.pulse_path(day, name)
        if not path.is_file():
            return None
        token = _current_token(day, slot, now)
        block = pane_read_cache.pulse_block(path, token) if token else None
        if not block or sources.source.local_time(block["known_from"]) > now:
            return None
        if (block["date"], block["slot"], block["span"]) != (day, slot, span):
            return None
        if span != 1:
            extra = block["extra_dates"]
            if len(extra) > sources.CLOSE_DAYS + 1 or not all(sources._day(d) and d < day for d in extra):
                return None
            if extra and digest(_supplement(extra)) != block["extra_proof"]:
                return None
        if _files_match(block["files"]):
            return block
    except _CACHE_ERRORS:
        pass
    return None


def board(day, slot, code):
    block = _lookup(day, slot, datetime.now(sources.CHINA), code=code)
    if block:
        item = block.get("board")
        if (isinstance(item, dict) and item.get("code") == code and item.get("date") == day
                and item.get("known") is True and item.get("slot") == block["slot"]):
            return item
    return None


def _main_block(day, slot, now):
    """One receipt covers both the closing overview and its default detail."""
    block = _lookup(day, slot, now, main=True)
    if not block:
        return None
    try:
        overview, item = block["overview"], block["board"]
        if (all((q["date"], q["slot"], q["known"]) == (day, slot, True) for q in (overview, item))
                and item["code"] == item["signal"]["code"] == _focus_code(overview)):
            return block
    except _CACHE_ERRORS:
        pass
    return None


def hand(day, slot, code, include_archive):
    """The UI resolves latest through its clock before asking for quotes."""
    if slot != "close" or code is not None:
        return None
    block = _main_block(day, slot, datetime.now(sources.CHINA))
    if not block or not block.get(_HAND):
        return None
    try:
        market = block[_HAND]
        links = market["links"]
        receipt = ("date", "slot", "known", "issue", "available", "source")
        if (market["fields"] != list(detail.HAND_FIELDS)
                or not isinstance(market["quotes"], dict)
                or set(links) != {*receipt, "topics"}
                or not isinstance(links["topics"], list)
                or any(links[k] != block["overview"][k] for k in receipt)):
            return None
        # Never return the market-wide quote map or retain a user's selection.
        revision, symbols = detail.hand_symbols(day, slot, include_archive)
        quotes = {}
        for symbol in symbols:
            row = market["quotes"][symbol]
            if not isinstance(row, list) or row[0] != symbol:
                return None
            quotes[symbol] = dict(zip(detail.HAND_FIELDS, row, strict=True))
        return {**links, "poolRevision": revision, "quotes": quotes}
    except _CACHE_ERRORS:
        return None


def _archive_proof(dates):
    fingerprint = verified_supplement_fingerprint(None, dates=dates, fields=reasons.ARCHIVE_FIELDS)
    return digest(fingerprint) if fingerprint else None


def _crowd_block(day, now):
    block = _lookup(day, "close", now, crowd=True)
    if not block:
        return None
    try:
        dates = block["warmup"]
        if (not isinstance(dates, list) or len(dates) > 19 or dates != sorted(set(dates))
                or not all(sources._day(d) and d < day for d in dates)
                or not block["archive"] or _archive_proof(dates) != block["archive"]):
            return None
        item = block["crowd"]
        if item is None:  # Valid omission for an oversized or unavailable result.
            return block
        view = item["view"]
        if (item["slot"] == "close" and item["basis"] == "收盘" and item["live"] == []
                and isinstance(item["history"], list) and 0 < len(item["history"]) <= sources.CLOSE_DAYS
                and item["date"] == item["asOf"] == view["date"] == item["history"][-1]["date"] == day
                and view["source"] == block["source"] and sources.source.local_time(view["source"]) <= now
                and all(isinstance(view[k], dict) for k in ("rows", "rank", "orders", "stages"))
                and "contrast" in item):
            return block
    except _CACHE_ERRORS:
        pass
    return None


def crowd(day, slot):
    # Intraday lists depend on the prior close *and* their actual captures.
    if slot != "close":
        return None
    block = _crowd_block(day, datetime.now(sources.CHINA))
    return block["crowd"] if block else None


def read(day, slot, scope=None, metric="gain", span=1, *, with_topic=False, with_rotation=False):
    """A damaged/missing cache never changes an API result or its error path."""
    now = datetime.now(sources.CHINA)
    if with_topic and scope is None and slot == "close":
        combined = _main_block(day, slot, now)
        if combined is not None:
            return {**combined["overview"], "initial_topic": combined["board"]}
    block = _lookup(day, slot, now, span)
    if not block:
        return None
    try:
        if scope is None:
            item = block["overview"]
            if (item["date"], item["slot"], item["known"]) == (day, block["slot"], True):
                if with_rotation:
                    sheet = block["matrices"]["concept/gain"]
                    if (sheet["date"], sheet["slot"], sheet["scope"], sheet["metric"], sheet["span"]) == (
                        day, block["slot"], "concept", "gain", 1
                    ):
                        return {**item, "initial_rotation": sheet}
                return item
        else:
            item = block["matrices"][f"{scope}/{metric}"]
            if (item["date"], item["slot"], item["scope"], item["metric"], item["span"]) == (
                day, block["slot"], scope, metric, span
            ):
                return item
    except _CACHE_ERRORS:
        pass
    return None


def _receipt(view, inputs, span, *, replay=False):
    day, slot = view.date, view.slot
    captures = {k: inputs.captures[k] for k in _prefix(slot, replay=replay) if k in inputs.captures}
    token = _token(day, slot, inputs.rows, inputs.supplement, captures)
    return token, {
        "date": day, "slot": slot, "span": span,
        "known_from": max(sources.source.local_time(q.frame.available)
                          for q in [*view.history, *view.live] if q).isoformat(),
    }


def _eligible(view, inputs, *, verified_gap=False):
    return bool((view.selected or verified_gap) and not view.errors
                and inputs.complete and inputs.supplement and inputs.files)


def _save(view, inputs, days, span=1, matrices=None, extra=None):
    if not _eligible(view, inputs):
        return
    files = dict(inputs.files)
    day, slot = view.date, view.slot
    token, payload = _receipt(view, inputs, span)
    if span == 1:
        # Intraday share comparisons need other days' same-time captures.
        # These remain live and are never derived from the closing matrix.
        metrics = rotation.METRICS if slot == "close" else ("gain", "limits")
        payload["overview"] = desk.overview(view)
        if slot == "close" and _self_contained(view) and _focus_code(payload["overview"]):
            payload["expects_main"] = True
        matrices = {
            f"{scope}/{metric}": rotation.matrix(view, scope, metric, 1)
            for scope in rotation.SCOPES for metric in metrics
        }
    else:
        if not extra.complete or (extra.extra_dates and not extra.supplement):
            return
        payload.update(extra_dates=extra.extra_dates, extra_proof=digest(extra.supplement))
        files.update(extra.files)
    if len(files) > MAX_FILES or not sources._valid(files):
        return
    root = published_dir()
    payload["files"] = {str(path.relative_to(root)): stamp for path, stamp in files.items()}
    payload["matrices"] = matrices
    pane_read_cache.save_pulse_block(day, _name(slot, span), token, payload, days)
    return token, payload


def _focus_code(overview):
    # Same first selection as the unpinned mainline in Pulse.tsx.
    initial = overview["active"] or overview["watch"]
    if initial:
        return initial[0]["code"]
    return next((s["code"] for s in overview["signals"] if s["scope"] == "concept" and s["p"] is not None), None)


def _self_contained(view):
    # Only if the ordinary detail uses this book exclusively. Short histories
    # can load earlier annual pools, extra prices and charts on demand.
    if len(view.history) < 20:
        return False
    window = view.selected.frame.window
    return not window or len(window.days) != 21 or window.days[0] in {d.date for d in view.history}


def on_demand(day, slot, *, with_topic=False, with_rotation=False):
    """Build one requested view during a disk miss, never the whole warm set."""
    main = with_topic and slot == "close"
    if not (main or with_rotation) or slot not in sources.SLOTS or not sources._day(day):
        return None
    now = datetime.now(sources.CHINA)
    if day > now.date().isoformat():
        return None

    def current(token, known_from, files):
        return (sources.source.local_time(known_from) <= now and token == _current_token(day, slot, now)
                and sources._valid(files))

    try:
        key = sources.sqlite_path(), published_dir(), day, slot, main
        cached = _recent.read(key)
        if cached:
            token, known_from, files, result = cached
            if current(token, known_from, files):
                return result

        inputs = sources.ReplayInputs()
        view = next(v for v in book.collect_steps(day, slot, now=now, inputs=inputs) if v is not None)
        result = desk.overview(view)
        if not _eligible(view, inputs) or len(inputs.files) > MAX_FILES:
            return result
        if main:
            code = _focus_code(result)
            if not code or not _self_contained(view):
                return result
            result["initial_topic"] = detail.detail(view, code)
        else:
            result["initial_rotation"] = rotation.matrix(view, "concept", "gain", 1)
        token, proof = _receipt(view, inputs, 1)
        if current(token, proof["known_from"], inputs.files):
            _recent.remember(key, (token, proof["known_from"], inputs.files, result))
            return result
    except _CACHE_ERRORS:
        pass
    return None


def _hand_steps(view):
    """Only public, closing-frame facts. Yield without holding a database connection."""
    current = view.selected
    symbols = current.frame.names.keys() | current.frame.prices.keys()
    if len(symbols) > 10_000:
        return None
    links = detail.links(view)
    yield
    prior = view.previous[-1] if view.previous else None
    quotes = {}
    for i, symbol in enumerate(sorted(symbols), 1):
        quotes[symbol] = list(detail.hand_quote(current, symbol, prior).values())
        if i % 1024 == 0:
            yield
    return {"fields": list(detail.HAND_FIELDS), "links": links, "quotes": quotes}


def _save_main_steps(view, days, token, block):
    try:
        quotes = yield from _hand_steps(view)
    except _CACHE_ERRORS:
        quotes = None
    if not _files_match(block["files"]):
        return
    pane_read_cache.save_pulse_block(
        view.date, "close-main", token, {**block, _HAND: quotes}, days, optional_key=_HAND,
    )


def _extend_main_steps(view, inputs, days, previous):
    """An upgrade of a valid first view must not rewrite all the other panels."""
    if not _eligible(view, inputs) or not _self_contained(view):
        return
    token, _ = _receipt(view, inputs, 1)
    path = pane_read_cache.pulse_path(view.date, "close-main")
    # A new publication or file replacement while the worker yielded invalidates
    # the earlier decision. The next pass can then use the normal rebuild.
    if (pane_read_cache.pulse_block(path, token) == previous
            and _files_match(previous["files"]) and sources._valid(inputs.files)):
        yield from _save_main_steps(view, days, token, previous)


def _board_steps(view, saved, days):
    if not saved or not _self_contained(view):
        return
    token, payload = saved
    common = {k: payload[k] for k in ("date", "slot", "span", "known_from", "files")}
    # Always prepare the default mainline for the three date shortcuts.
    # Only the most recent day gets the additional rotation winners.
    focus = _focus_code(payload["overview"])
    scopes = rotation.SCOPES if view.slot == "close" else ("concept",)
    limit = 3 if view.slot == "close" else 1
    seen = set()
    for scope in (scopes if view.date == days[-1] else ("concept",)):
        current = payload["matrices"][f"{scope}/gain"]["days"][-1]
        winners = [r["code"] for r in current["rows"][:limit]] if view.date == days[-1] else []
        for code in (focus, *winners):
            if not code or code in seen:
                continue
            seen.add(code)
            item = detail.detail(view, code)
            if code == focus and view.slot == "close":
                block = {**common, "overview": payload["overview"], "board": item}
                yield from _save_main_steps(view, days, token, block)
            pane_read_cache.save_pulse_block(view.date, _board_name(view.slot, code), token,
                                            {**common, "board": item}, days, max_bytes=768 * 1024)
        yield


def _crowd_steps(view, inputs, days):
    """Reuse the verified book once, without keeping the API's rolling series in the worker."""
    try:
        if (view.slot != "close" or not _eligible(view, inputs) or not _self_contained(view)
                or len(inputs.files) > MAX_FILES):
            return
        dates = tuple(reasons.warmup_dates(view.history))
        if dates != tuple(sorted(set(dates))) or not all(sources._day(d) and d < view.history[0].date for d in dates):
            return
        doc, fingerprint = load_supplement_with_fingerprint(dates=dates, fields=reasons.ARCHIVE_FIELDS)
        if not fingerprint:
            return
        token, block = _receipt(view, inputs, 1)
        block.update(warmup=dates, archive=digest(fingerprint), source=view.selected.frame.available)
        early = reasons.archive_rows(dates, doc)
        del doc
        for series in cohort.series_steps(view.history, early):
            if series is None:
                yield
            else:
                block["crowd"] = trial.crowd_view(view, series) if series[-1] else None
        yield
        # The publication or the annual evidence may have changed during a pause.
        if (block["archive"] != _archive_proof(dates)
                or token != _current_token(view.date, "close", datetime.now(sources.CHINA))
                or not sources._valid(inputs.files)):
            return
        root = published_dir()
        block["files"] = {str(path.relative_to(root)): stamp for path, stamp in inputs.files.items()}
        pane_read_cache.save_pulse_block(view.date, _CROWD, token, block, days, optional_key="crowd")
    except _CACHE_ERRORS:
        return
    finally:
        # daily() keys contain the full market session and its rolling windows.
        reasons.daily.cache_clear()


def _long_steps(view, inputs, days, span):
    """Include earlier trading-day artifacts and any pinned chart used as a base."""
    extra = sources.ReplayInputs()
    matrices = {}
    for scope in rotation.SCOPES:
        prior = extra.supplement
        for bars in rotation.bar_steps(view.sequence, span, scope, inputs=extra):
            if bars is None:
                yield
                continue
            if not extra.complete or (extra.extra_dates and not extra.supplement):
                return
            if prior and prior != extra.supplement:
                return
            for metric in ("gain", "flow"):
                matrices[f"{scope}/{metric}"] = rotation.matrix(view, scope, metric, span, bars=bars)
    _save(view, inputs, days, span, matrices, extra)
    yield


def warm_steps(day, days):
    """Give priority to first views. Never lease a SQL connection across yields."""
    now = datetime.now(sources.CHINA)
    receipts = sources.available(day, now)
    pending = []
    upgrade = None
    need_crowd = False
    for slot in reversed(receipts):
        if day != days[-1] and slot != "close":
            continue
        # The worker can stop between the matrix and its separate default
        # detail. A partial warm pass must not leave date switches cold forever.
        saved = _lookup(day, slot, now)
        if not saved:
            pending.append(slot)
        elif slot == "close" and saved.get("expects_main"):
            main = _main_block(day, slot, now)
            # A null marker means this publication could not fit the optional quotes.
            if not main:
                pending.append(slot)
            elif _HAND not in main and pane_read_cache.pulse_marker_fits(main, _HAND):
                upgrade = main
            if saved.get("files"):
                yield
                need_crowd = _crowd_block(day, now) is None
        yield
    spans = []
    if "close" in receipts and day in days[-2:]:
        for span in rotation.PERIODS[1:]:
            if not _lookup(day, "close", now, span):
                spans.append(span)
            yield
    if not pending and not spans and not upgrade and not need_crowd:
        return
    try:
        closing = None
        for closed in (True, False):
            slots = [s for s in pending if (s == "close") == closed]
            if not slots and not (closed and (spans or upgrade or need_crowd)):
                continue
            inputs = sources.ReplayInputs()
            for view in book.collect_steps(day, "close" if closed else slots[0], now=now, inputs=inputs):
                if view is None:
                    yield
                    continue
                if closed and spans and view.selected and not view.errors:
                    closing = view, inputs
                if closed and upgrade:
                    yield from _extend_main_steps(view, inputs, days, upgrade)
                for slot in slots:
                    # Reconstruct only the prefix visible at this particular slot.
                    prefix = view.live[:len(_prefix(slot))]
                    current = replace(view, slot=slot, live=prefix, evidence=None)
                    saved = _save(current, inputs, days)
                    yield
                    yield from _board_steps(current, saved, days)
                    if closed and saved and saved[1].get("expects_main"):
                        need_crowd = True
                if closed and need_crowd:
                    yield from _crowd_steps(view, inputs, days)
        if closing:
            for span in spans:
                yield from _long_steps(*closing, days, span)
    finally:
        book.release_idle_history()
