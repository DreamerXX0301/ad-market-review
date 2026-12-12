"""A member search is a filter of one retained observation, including at noon."""
from hashlib import sha256
import json
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.routers import intraday as routes
from app.services import intraday_members as members, noon_sector_views


DAY, PRIOR, CODE = '2026-11-05', '2026-11-04', '885003.TI'
SYMBOLS = ['600001.SH', '600002.SH', '300003.SZ', '000004.SZ', '000005.SZ']


def _base(**values):
    return dict({'date': DAY, 'slot': '1030', 'snapshot_id': 'intraday_' + 'a' * 32,
                 'topic_code': CODE, 'sort': 'change_pct', 'direction': 'desc',
                 'limit': 1, 'page': 1, 'board': 'all'}, **values)


def _quotes():
    return [{'instrument_id': symbol, 'latest_price': 10 + i, 'amount': 100 * i,
             'change_pct': i * 10, 'prev_close': 10, 'price_basis': 'none', 'currency': 'CNY',
             'name': name} for i, (symbol, name) in enumerate(zip(
                 SYMBOLS, ['甲方科技', '北方科技', '北方材料', '新材料', '无报价']))]


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setattr(members, 'suspensions_for_date', lambda _: {})


@pytest.mark.parametrize(('query', 'hits'), [
    ('科技', [1, 0]), ('北方', [2, 1]), (' bFKJ ', [1]), ('beifangcailiao', [2]),
    ('６００００１', [0]), ('0002.sh', [1]), ('北方科枝', []), ('bfkjx', []), ('無', []),
])
def test_search_before_sort_and_page_does_not_change_coverage(query, hits):
    rows = [members._stock(q['instrument_id'], q, valid=i != 4) for i, q in enumerate(_quotes())]
    def read(**filters):
        return members._page(_base(query=query, **filters), rows, complete=True, observed=PRIOR, basis='test')
    result = read()
    assert result['matched'] == len(hits)
    assert result['total'] == 5 and result['quote_coverage'] == {'valid': 4, 'total': 5}
    assert result['state'] == 'partial'
    assert [r['instrument_id'] for r in result['items']] == [SYMBOLS[i] for i in hits[:1]]
    if len(hits) == 2:
        assert read(page=2)['items'][0]['instrument_id'] == SYMBOLS[hits[1]]
        assert read(direction='asc')['items'][0]['rank'] == 2


def _pool(*idx):
    return {'state': 'observed', 'items': [{'instrument_id': SYMBOLS[i]} for i in idx]}


def _receipts(noon=False):
    events = {k: _pool(*rows) for k, rows in (
        ('limit_up', [0, 1, 2, 4]), ('limit_break', [0, 3]))}
    t = DAY + ('T11:35:00+08:00' if noon else 'T10:30:00+08:00')
    result = {'date': DAY, 'slot': 'noon' if noon else '1030', 'collected_start_at': t, 'collected_end_at': t}
    if noon:
        result.update(events=events, sources=[{'domain': k + '_page_1', 'state': 'received', 'source': 'fuyao',
                      'endpoint': '/api/a-share/special-data/' + k.replace('_', '-') + '-pool',
                      'sha256': 'a' * 64, 'source_timestamp': {'state': 'observed', 'time': t}} for k in events])
    else:
        result.update(sealed_pool_input=events['limit_up'], ladder={'broken_board': events['limit_break']},
                      source_checks=[{'domain': k + '_page_1', 'state': 'accepted',
                                      'response_sha256': 'a' * 64, 'source_time': t} for k in events])
    return result


def test_live_frozen_pool_filters_use_valid_quotes_and_exclude_conflicts(monkeypatch):
    snapshot = {**_receipts(), 'board_stocks': {CODE: {'member_date': PRIOR}},
                'comparison_input': {'stocks': _quotes()[:-1]}}
    monkeypatch.setattr(members.intraday, 'decode_snapshot', lambda _: snapshot)
    monkeypatch.setattr(members, '_member_provenance', lambda _: ('frozen', PRIOR, None))
    monkeypatch.setattr(members, '_topic_members', lambda *_, **kw: (SYMBOLS, PRIOR, True))
    monkeypatch.setattr(members, '_bound_market', lambda _: SimpleNamespace(
        instruments=lambda **kw: _quotes(), reference=lambda: {}, status=lambda: {}))
    def read(**filters):
        return members._live(_base(**filters), {})
    result = read(pool='sealed')
    assert result['matched'] == 2 and result['items'][0]['instrument_id'] == SYMBOLS[2]
    assert result['pool_state'] == 'partial'
    assert 'pool_state' not in read()
    assert read(pool='sealed', page=2)['items'][0]['instrument_id'] == SYMBOLS[1]
    assert read(pool='sealed', board='main', query='北方')['matched'] == 1
    assert read(pool='sealed', board='chinext', query='科技')['matched'] == 0
    assert read(pool='broken')['items'][0]['instrument_id'] == SYMBOLS[3]
    assert read(pool='broken')['matched'] == 1
    snapshot['ladder']['broken_board'] = _pool()
    assert read(pool='broken')['pool_state'] == 'observed'
    assert read(pool='broken')['matched'] == 0
    snapshot['source_checks'] = []
    assert read(pool='sealed')['pool_state'] == 'unknown'
    assert read(pool='sealed')['matched'] == 0
    assert read()['matched'] == 5


def test_noon_filter_is_bound_to_evidence_and_original_sha(monkeypatch):
    payload = {**_receipts(True), 'version': 'noon-snapshot-v1', 'sector_memberships': {}}
    frozen = [{**row, 'quote_available': i != 4,
               'current_events': ['limit_break' if i == 3 else 'limit_up']} for i, row in enumerate(_quotes())]
    monkeypatch.setattr(noon_sector_views, 'sector_member_rows', lambda *_: {
        'items': frozen, 'state': 'available', 'members_complete': True,
        'membership_as_of': PRIOR, 'membership_basis': 'test'})
    monkeypatch.setattr(noon_sector_views, 'close_classifications', lambda *_: {})
    def read(pool, digest=None):
        raw = json.dumps(payload)
        return members._noon(_base(slot='noon', pool=pool), {'payload_json': raw,
            'content_sha256': digest or sha256(raw.encode()).hexdigest()})
    assert read('sealed')['matched'] == 2
    assert read('broken')['matched'] == 1
    assert read('broken')['pool_state'] == 'partial'
    assert read('sealed', 'x')['state'] == 'unknown'
    payload['sources'] = []
    assert read('broken')['pool_state'] == 'unknown'
    assert read('broken')['matched'] == 0


def test_contract_limits_and_default_compatibility(monkeypatch):
    app = FastAPI()
    app.include_router(routes.router)
    client = TestClient(app)
    url = '/api/v1/market/intraday/members'
    monkeypatch.setattr(members, '_snapshot', lambda _: None)
    base = _base()
    body = client.get(url, params=base).json()
    assert body['state'] == 'missing' and 'pool' not in body and 'query' not in body
    selected = client.get(url, params={**base, 'query': 'xy', 'pool': 'sealed'}).json()
    assert selected['pool'] == 'sealed' and selected['query'] == 'xy'
    for patch in ({'query': '长' * 81}, {'pool': 'guess'}, {'slot': 'close', 'pool': 'sealed'},
                  {'slot': 'auction', 'pool': 'broken'}):
        assert client.get(url, params={**base, **patch}).status_code == 422
