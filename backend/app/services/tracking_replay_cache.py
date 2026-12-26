"""Discardable proof of previously replayed quote prefixes, never a decision cache.

Only a worker follow-up writes this file. A match permits a *database* check
before expensive computation. The live event, policy, task and silent state
are checked in a separate transaction for each historical date. The next
day never inherits a transaction, policy or result from its predecessor.
"""
from contextlib import contextmanager
from contextvars import ContextVar
from hashlib import sha256
import json
import os
import stat
from tempfile import NamedTemporaryFile
from time import monotonic_ns

from app.analytics import adjustments
from app.analytics.support_resistance import _day, _number, _valid_bar
from app.domain import strategy_prices, tracking_level_prune
from app.infrastructure.work_cache import private_directory

VERSION = 'tracking-replay-inputs-v1'
_DIRECTORY = '.tracking-replay'
_FILENAME = 'inputs-v1.json'
MAX_BYTES = 8 * 1024 * 1024
MAX_ROUNDS = 50000
MAX_GROUP_DAYS = 8
GROUP_BUDGET_NS = 3_000_000
_CACHE_ERRORS = (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError)


_measurement = ContextVar('tracking_replay_measurement', default=None)


@contextmanager
def measure():
    """Return anonymous counters to the enclosing sync event only."""
    profile = {}
    token = _measurement.set(profile)
    try:
        yield profile
    finally:
        _measurement.reset(token)


def record(rounds, matched, shortcuts, saved):
    profile = _measurement.get()
    if profile is not None:
        profile.update(active_rounds=rounds, verified_prefixes=matched,
                       avoided_review_days=shortcuts, input_summary_saved=saved)


def _encode(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':')).encode()


def _signature(value):
    return sha256(_encode(value)).hexdigest()


def _path(create):
    directory = private_directory(_DIRECTORY, create=create)
    if directory is None:
        return None
    path = directory / _FILENAME
    if path.is_symlink():
        raise ValueError('cache path symlink')
    if path.exists():
        info = path.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                or stat.S_IMODE(info.st_mode) & 0o077):
            raise ValueError('cache file unavailable')
    return path


def _load(day, sessions):
    try:
        path = _path(False)
        if path is None or not path.exists():
            return None, {}
        with path.open('rb') as stream:
            data = stream.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return None, {}
        saved, checksum = json.loads(data)
        if (not isinstance(saved, dict) or saved['version'] != VERSION
                or not isinstance(saved['rounds'], dict) or len(saved['rounds']) > MAX_ROUNDS
                or not _day(saved['day']) or saved['day'] > day or saved['day'] not in sessions
                or checksum != _signature(saved)):
            return None, {}
        return saved['day'], saved['rounds']
    except _CACHE_ERRORS:
        return None, {}


def _identity(row):
    return _signature([VERSION, strategy_prices.VERSION, tracking_level_prune.VERSION,
                       tracking_level_prune.LEVEL_ALGORITHM, adjustments.VERSION,
                       row['round_id'], row['strategy_id'], row['instrument_id'],
                       row['entry_business_date'], row['entry_price_e8'], row['entry_basis_json'],
                       row['entry_policy_version'], row['entry_strategy_version'], row['entry_snapshot_id']])


def start(day, calendar, primary, generation, verified):
    """Disable the shortcut for legacy markets or a mismatched published head."""
    if (not isinstance(verified, tuple) or not verified
            or (verified[0] == 'verified-condition-sources-v1'
                and (len(verified) != 5 or verified[2] != generation))
            or not primary or not generation or primary['generation'] != generation
            or primary['data_end'] != day or not _day(day) or day not in calendar
            or not all(_day(d) for d in calendar) or sorted(set(calendar)) != list(calendar)):
        return None
    return ReplayInputs(day, calendar)


class ReplayInputs:
    def __init__(self, day, calendar):
        self.day = day
        self.calendar = [d for d in calendar if d <= day]
        self.sessions = set(self.calendar)
        self.cutoff, self.previous = _load(day, self.sessions)
        self.current = {}

    def match(self, row, bars, actions):
        """Verify the *whole* previously visible prefix, including pre-entry warmup.

        New sessions may be appended. Changes to any preceding quote, calendar
        day, action or source field invalidate the round. Historical gaps at
        an individual review date are checked separately by the caller.
        """
        try:
            if (not bars or not isinstance(actions, list) or len(self.current) >= MAX_ROUNDS
                    or row['entry_business_date'] not in self.sessions):
                return None
            symbol = row['instrument_id']
            dated = []
            for event in actions:
                if (not isinstance(event, dict) or not _day(event.get('date'))
                        or event.get('thscode', event.get('instrument_id')) != symbol):
                    return None
                if event['date'] <= self.day:
                    dated.append(event)
            dates = {event['date'] for event in dated}
            if len(dates) != len(dated):
                return None
            last = ''
            for bar in bars:
                if not isinstance(bar, dict):
                    return None
                day = bar['date']
                if (day not in self.sessions or day <= last or bar.get('instrument_id') != symbol
                        or bar.get('corporate_action_coverage_known') is not True
                        or bar.get('corporate_action') is not (day in dates)
                        or not _valid_bar(bar, 'D') or not _number(bar.get('volume'))):
                    return None
                last = day
            if dated and not adjustments.action_plan(bars, dated, self.day, self.calendar)['usable']:
                return None
            key = _identity(row)
            self.current[key] = _signature([self.calendar, bars, dated])
            if self.cutoff is None or key not in self.previous:
                return None
            observed = self.current[key] if self.cutoff == self.day else _signature([
                [d for d in self.calendar if d <= self.cutoff],
                [b for b in bars if b['date'] <= self.cutoff],
                [a for a in dated if a['date'] <= self.cutoff]])
            return self.cutoff if self.previous[key] == observed else None
        except _CACHE_ERRORS:
            return None

    def save(self):
        """One bounded replace outside business transactions, including on a cold run."""
        try:
            saved = {'version': VERSION, 'day': self.day, 'rounds': self.current}
            data = _encode([saved, _signature(saved)])
            if len(data) > MAX_BYTES:
                return False
            path = _path(True)
            with NamedTemporaryFile(dir=path.parent, delete_on_close=False) as temp:
                temp.write(data)
                temp.close()
                os.replace(temp.name, path)
            return True
        except _CACHE_ERRORS:
            return False


def inert(row, day, sessions):
    """Mirrors the no-op cases of _level_replay for strictly past dates."""
    if row['level_prune_state_json'] is None or day == row['entry_business_date']:
        return True
    try:
        state = json.loads(row['level_prune_state_json'])
        return (isinstance(state, dict) and _day(state.get('last_evaluated_date'))
                and state['last_evaluated_date'] in sessions and day <= state['last_evaluated_date'])
    except _CACHE_ERRORS:
        return False


def confirmed(connection, row, day, policy_version, age):
    """Never upgrade an unknown, adopt a silent state, or create a missing receipt."""
    if age is None:
        return False
    events = connection.execute("""SELECT event_key,evidence_json,data_snapshot_id
        FROM tracking_event WHERE round_id=? AND business_date=? AND event_type='review'
        AND trading_age=? AND data_state='ready' AND outcome IN ('satisfied','not_satisfied')""",
        (row['round_id'], day, age))
    key = row['round_id'] + ':' + day + ':review'
    for event in events:
        if event['event_key'] not in (key, key + ':policy:' + str(policy_version)):
            continue
        try:
            proof = json.loads(event['evidence_json'])
            if (isinstance(proof, dict) and proof['policy_version'] == policy_version
                    and event['data_snapshot_id'] and proof['source_snapshot_id'] == event['data_snapshot_id']
                    and proof['comparison_state'] in ('not_required', 'verified')
                    and isinstance(proof['alerts']['result'], bool)
                    and isinstance(proof['exits']['result'], bool)):
                return True
        except _CACHE_ERRORS:
            continue
    return False


def window(dates, start):
    """Bound phase reuse only. Each successful read still commits on its own."""
    end = monotonic_ns() + GROUP_BUDGET_NS
    for day in dates[start:start + MAX_GROUP_DAYS]:
        yield day
        if monotonic_ns() >= end:
            break
