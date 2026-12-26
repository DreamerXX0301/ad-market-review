"""Resolve an unambiguous stock identity from the published local directory.

Only identity metadata is read. No prices, mutable DuckDB, provider, business
write, fuzzy company-name guess or research-cache renewal is involved.
"""
import re
import sqlite3
import unicodedata

from app.services.ai_read_tools import _heads, _market, _denied


def resolve_scope_focus(text: str, *, page_id=None, verified=None) -> dict:
    if not isinstance(text, str) or not (1 if page_id else 2) <= len(text) <= 2000:
        return {}
    question = ''.join(c for c in unicodedata.normalize('NFKC', text)
                       if unicodedata.category(c) != 'Cf').casefold()
    codes = set(re.findall(r'(?<![a-z0-9])(\d{6}(?:\.[a-z]+)?)(?![a-z0-9])', question))
    if page_id and any(code not in (page_id.casefold(), page_id[:6]) for code in codes):
        page_id = None
    fallback = verified if verified and verified.get('instrument_id') == page_id else {}
    try:
        before = _heads()
        market = _market(before)
        status = market.status()
        if _denied(status):
            return {}
        if not status.get('ready'):
            return fallback
        if _denied(market.reference() if hasattr(market, 'reference') else {}):
            return {}
        rows = market.instruments('', limit=10000)
        candidates = {}
        page = {}
        for row in rows:
            identifier, name = row.get('instrument_id'), row.get('name')
            if (not isinstance(identifier, str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', identifier)
                    or not isinstance(name, str) or not 2 <= len(name) <= 100):
                continue
            normalized_name = unicodedata.normalize('NFKC', name).casefold()
            selected = normalized_name in question or identifier.casefold() in codes or identifier[:6] in codes
            if not selected and identifier != page_id:
                continue
            if _denied(row) or row.get('kind') != 'stock':
                return {}
            item = {'instrument_id': identifier, 'name': name}
            if identifier == page_id:
                page = item
            if selected:
                candidates[identifier] = item
                if len(candidates) > 1:
                    return {}
        if before != _heads():
            return {}
        if candidates:
            selected = next(iter(candidates.values()))
            code = selected['instrument_id']
            return selected if all(c in (code.casefold(),code[:6]) for c in codes) else {}
        return page or fallback
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, sqlite3.Error):
        # An unavailable/changed directory never grants authority or leaks paths.
        return {}

def resolve_page_focus(text, anchor, trusted):
    """Resolve an exact directory entry. Never let an old page override another code."""
    identifier = anchor.get('instrument_id')
    if (anchor.get('kind') != 'stock' or not isinstance(identifier, str)
            or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', identifier)):
        return resolve_scope_focus(text)
    return resolve_scope_focus(text, page_id=identifier, verified=trusted.get('validated_stock_focus'))


def latest_completed():
    """Read published metadata on the worker, outside the submission transaction."""
    from app.services.ai_observation import valid_day
    try:
        heads = _heads()
        status = _market(heads).status()
        day = status.get('data_end')
        if status.get('ready') and valid_day(day) and heads == _heads():
            return day
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, sqlite3.Error):
        pass
    return None
