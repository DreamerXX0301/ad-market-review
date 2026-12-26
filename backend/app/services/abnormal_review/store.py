"""Small immutable projections. SQLite publishes only dated object references."""
from __future__ import annotations

import json
import sqlite3

from app import core
from app.services.dragon_tiger import Store
from app.services.fuyao_review.store import bind, head
from .evidence import INVALID

VERSION = 'abnormal-review-v1'
OPERATION = 'abnormal_review'
SOURCES = {'sse_main': '上交所主板', 'sse_star': '上交所科创板', 'eastmoney_lhb': '东方财富龙虎榜'}
ROLLING = 'rolling'


def store():
    root = core.published_dir() / VERSION
    if root.is_symlink():
        raise ValueError('异动资料目录异常')
    return Store(root)


def slot(day):
    return VERSION + ':' + day


def job_for(db, day):
    row = db.execute("""SELECT job_id AS task_id,status,phase,accepted_batches AS progress,error_summary,
        json_extract(parameters_json,'$.scheduled_review.slot') AS scheduled_slot,finished_at_ms
        FROM job WHERE target_date=? AND kind='source_check' AND json_extract(parameters_json,'$.operation')=?
        ORDER BY created_at_ms DESC,rowid DESC LIMIT 1""", (day, OPERATION)).fetchone()
    return dict(row) if row else None


def save(source, days, data):
    return store().save({'version': VERSION, 'source': source, 'days': days, 'data': data,
                         'fetched_at_ms': core.now_ms()})


def publish(db, updates):
    for day, changes in updates.items():
        original = head(db, slot(day))
        bind(db, slot(day), {**original, **changes})


def _pointers(days, factory):
    slots = {slot(day): day for day in days}
    with factory() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        rows = db.execute('SELECT key,value_json FROM platform_setting WHERE key IN ('
                          + ','.join('?' for _ in slots) + ')', list(slots)).fetchall()
        job = job_for(db, days[-1])
    refs = {}
    for key, raw in rows:
        try:
            value = json.loads(raw)
            if isinstance(value, dict):
                refs[slots[key]] = value
        except INVALID:
            continue
    return refs, job


def load(days, snapshot, *, factory=None):
    sources = {name: [] for name in SOURCES}
    events, documents, rolling, job = [], {}, None, None
    try:
        refs, job = _pointers(days, factory or core.connect)
        reader = store()
    except (sqlite3.Error, *INVALID):
        return sources, events, rolling, job
    for day in days:
        for source, pointer in refs.get(day, {}).items():
            issuer = source.startswith('cninfo:')
            if not issuer and source not in SOURCES and (source != ROLLING or day != days[-1]):
                continue
            try:
                identity = (pointer['record_ref'], pointer['sha256'])
                if identity not in documents:
                    documents[identity] = reader.object(pointer)
                doc = documents[identity]
                if doc['version'] != VERSION or doc['source'] != source or day not in doc['days']:
                    continue
                data = doc['data']
                if source == ROLLING:
                    if data['date'] == day and data['snapshot_id'] == snapshot:
                        rolling = {**data, 'fetched_at_ms': doc['fetched_at_ms'], 'evidence_sha256': identity[1]}
                elif issuer:
                    if (data['trigger_date'] == day and data['source'] == 'cninfo'
                            and source == 'cninfo:' + data['instrument_id'] + ':' + data['rule']):
                        events.append({**data, 'fetched_at_ms': doc['fetched_at_ms'], 'evidence_sha256': identity[1]})
                else:
                    matched = [{**event, 'fetched_at_ms': doc['fetched_at_ms'], 'evidence_sha256': identity[1]}
                               for event in data['events'] if event['trigger_date'] == day and event['source'] == source]
                    sources[source].append(day)
                    events.extend(matched)
            except INVALID:
                continue
    return sources, events, rolling, job
