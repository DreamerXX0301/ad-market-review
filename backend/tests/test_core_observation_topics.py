"""Dated core classifications stay independent from prices and later sources."""
from copy import deepcopy

import pytest

from app import core
from app.services import core_observation_topics as classification
from test_market_history import archives

A, B = '000530.SZ', '002148.SZ'
DAY, BEFORE, OLDER = '2026-11-20', '2026-11-19', '2026-11-18'


def tag(code='881001.TI', *, name='通用设备', kind='industry', day=OLDER, members=(A,), source='fuyao'):
    return {'topic_id': source + '-' + code, 'topic_code': code, 'name': name, 'kind': kind,
            'observed_date': day, 'instrument_ids': list(members), 'source': source,
            'members_complete': True, 'historical_membership': False}


class LocalMarket:
    def __init__(self, day=DAY, generation='market-current', reference=None):
        self.day, self.generation, self.saved_reference = day, generation, reference

    def status(self):
        return {'snapshot_id': self.generation, 'data_end': self.day}

    def reference(self):
        if self.saved_reference is None:
            pytest.fail('an exact dated archive must not open the current global reference')
        return deepcopy(self.saved_reference)

    def verify_condition_sources(self):
        return ('verified-test-fixture', self.generation)

    def history_for_instruments(self, *_a, **_k):
        pytest.fail('classifications must not read quotes or historical price frames')

    bars = topics = topics_data = history_for_instruments


def prepare(market, symbols=(A, B), **kwargs):
    return classification.prepare_classifications(market,
        {'business_date': market.day, 'market_snapshot_id': market.generation}, list(symbols), **kwargs)


def test_classification_keeps_member_collection_date_and_quote_basis_separate(archives):
    _, save = archives
    path, _ = save('market-current', DAY, {'topics': [tag(), tag('885001.TI', kind='concept', name='机器人')]})
    result = prepare(LocalMarket())
    item = result['by_symbol'][A]
    assert item['state'] == 'known'
    assert item['date'] == item['quote_date'] == item['source_snapshot_day'] == DAY
    assert {t['source_observed_date'] for t in item['items']} == {OLDER}
    assert {t['kind'] for t in item['items']} == {'industry', 'concept'}
    assert item['source_descriptor_sha256'] == core.hash_file(path)
    assert item['source_snapshot_id'] == 'market-current'
    assert result['source']['catalog_sha256'] and result['source']['topics_sha256']
    assert classification.validated(item, DAY) == item
    assert '上涨原因' in item['scope']
    unknown = result['by_symbol'][B]
    assert unknown['state'] == 'unknown' and unknown['items'] == []
    assert '缺少不等于不属于' in unknown['reason']


def test_later_archive_cannot_backfill_an_older_membership_even_if_observed_date_matches(archives):
    _, save = archives
    save('market-later', DAY, {'topics': [tag(day=BEFORE)]})
    # A changed/imported adapter cannot evade its registered later source by
    # presenting the same reference as though its price window ended earlier.
    market = LocalMarket(BEFORE, 'market-later', {'topics': [tag(day=BEFORE)]})
    result = prepare(market)
    assert result['by_symbol'][A]['state'] == 'unknown'
    assert result['by_symbol'][A]['source_snapshot_id'] is None
    assert '最新成员' in result['by_symbol'][A]['reason']


def test_exact_older_archive_wins_over_new_current_members(archives):
    _, save = archives
    save('market-older', BEFORE, {'topics': [tag(day=OLDER)]})
    save('market-current', DAY, {'topics': [tag(day=DAY, members=(B,), name='当日新行业')]})
    result = prepare(LocalMarket(BEFORE, 'market-older'))
    assert result['by_symbol'][A]['items'][0]['name'] == '通用设备'
    assert result['by_symbol'][B]['state'] == 'unknown'
    assert result['source']['source_snapshot_id'] == 'market-older'


def test_future_unknown_dates_and_mismatched_provider_codes_are_not_displayed(archives):
    _, save = archives
    bad_id = {**tag(), 'topic_id': 'fuyao-881002.TI'}
    bad_alias = {**tag(), 'code': '881003.TI'}
    invalid = [bad_id, bad_alias, tag(day='2026-11-21'), {**tag(), 'observed_date': None},
               {**tag(), 'topic_code': '../881001.TI'}]
    save('market-current', DAY, {'topics': invalid})
    value = prepare(LocalMarket())['by_symbol'][A]
    assert value['state'] == 'unknown' and value['items'] == []


def test_warm_source_sha_failure_does_not_fallback_to_current_members(archives):
    _, save = archives
    path, _ = save('market-current', DAY, {'topics': [tag()]})
    market = LocalMarket(reference={'topics': [tag(name='不应回填的现行行业')]})
    assert prepare(market)['by_symbol'][A]['state'] == 'known'
    raw = path.read_bytes();changed = raw.replace('通用设备'.encode(), '其他设备'.encode())
    assert len(raw) == len(changed)
    path.write_bytes(changed)
    value = prepare(market)['by_symbol'][A]
    assert value['state'] == 'unknown' and value['items'] == []
    assert 'SHA' in value['reason']


def test_selected_day_publication_and_gc_change_the_sql_binding(archives):
    _, save = archives
    _, ident = save('market-a', DAY, {'topics': [tag()]})
    with core.connect() as connection:
        first = classification.classification_source_sql(connection, DAY)
        connection.execute("INSERT INTO snapshot_gc(snapshot_id,state,changed_at_ms,reason) VALUES(?,'purged',?,'fixture')",
                           (ident, core.now_ms()))
        second = classification.classification_source_sql(connection, DAY)
    assert first != second
    assert prepare(LocalMarket(generation='market-a'))['by_symbol'][A]['state'] == 'unknown'
    save('market-z', DAY, {'topics': [tag(name='重新核验的行业')]})
    new = prepare(LocalMarket())
    assert new['source']['catalog_sha256'] != first
    assert new['by_symbol'][A]['items'][0]['name'] == '重新核验的行业'


def test_source_change_during_preparation_rejects_mixed_result(archives):
    _, save = archives
    save('market-a', DAY, {'topics': [tag()]})
    calls = [0]
    def guard():
        calls[0] += 1
        if calls[0] == 3:
            save('market-z', DAY, {'topics': [tag(name='中途变更')]})
    with pytest.raises(ValueError, match='来源在准备期间已变化'):
        prepare(LocalMarket(), guard=guard)


def test_known_and_missing_classification_do_not_read_prices_or_create_jobs(archives, monkeypatch):
    from app.adapters.providers import ProviderClient
    _, save = archives
    save('market-current', DAY, {'topics': [tag()]})
    monkeypatch.setattr(ProviderClient, 'request', lambda *_a, **_k:pytest.fail('must not fetch a provider'))
    with core.connect() as connection:
        count = connection.execute('SELECT count(*) FROM job').fetchone()[0]
    result = prepare(LocalMarket())
    assert result['by_symbol'][A]['state'] == 'known' and result['by_symbol'][B]['state'] == 'unknown'
    with core.connect() as connection:
        assert connection.execute('SELECT count(*) FROM job').fetchone()[0] == count


def test_duplicate_conflicting_classification_is_not_chosen_arbitrarily(archives):
    _, save = archives
    concept = tag('885001.TI', kind='concept', name='机器人')
    save('market-current', DAY, {'topics': [tag(), tag(members=(B,)), concept, deepcopy(concept)]})
    result = prepare(LocalMarket())
    assert [x['name'] for x in result['by_symbol'][A]['items']] == ['机器人']
    assert result['by_symbol'][B]['state'] == 'unknown'


def test_invalid_members_do_not_erase_known_relation_or_claim_complete_catalog(archives):
    _, save = archives
    save('market-current', DAY, {'topics': [tag(members=(A, 'invalid'))]})
    item = prepare(LocalMarket())['by_symbol'][A]
    assert item['state'] == 'known' and item['items'][0]['members_complete'] is False
    assert classification.validated(item, DAY) == item


def test_compact_display_omits_only_provider_trading_qualifications(archives):
    _, save = archives
    rows = [tag(), tag('885001.TI', kind='concept', name='机器人')]
    rows += [tag(f'88500{i}.TI', kind='concept', name=name) for i, name in
             enumerate(('融资融券', '深股通', '沪股通'), 2)]
    rows.append(tag('custom-sector', kind='concept', name='融资融券', source='local-manual'))
    save('market-current', DAY, {'topics': rows})
    value = prepare(LocalMarket())['by_symbol'][A]
    assert len(value['items']) == 6
    featured = classification.featured_items(value)
    assert len(featured) == 3 and featured[0]['kind'] == 'industry'
    assert all(not classification.is_trading_attribute(t) for t in featured)
    assert any(t['source'] == 'local-manual' and t['name'] == '融资融券' for t in featured)
    assert value['total_count'] == 6 and value['truncated'] is False


@pytest.mark.parametrize('change', ['date', 'quote_date', 'snapshot_day', 'member_date', 'source_code', 'content_sha'])
def test_http_sanitization_is_pure_and_preserves_prices_when_classification_is_bad(archives, monkeypatch, change):
    _, save = archives
    save('market-current', DAY, {'topics': [tag()]})
    value = prepare(LocalMarket())['by_symbol'][A]
    if change in ('date', 'quote_date'):value[change] = '2026-11-21'
    elif change == 'snapshot_day':value['source_snapshot_day'] = '2026-11-21'
    elif change == 'member_date':value['items'][0]['source_observed_date'] = '2026-11-21'
    elif change == 'source_code':value['items'][0]['source_code'] = '881002.TI'
    else:value['content_sha256'] = '0' * 64
    if change != 'content_sha':value['content_sha256'] = core.digest({k:v for k,v in value.items() if k!='content_sha256'})
    monkeypatch.setattr(classification, 'connect', lambda:pytest.fail('HTTP sanitizer must be SQLite/file independent'))
    quote = {'date': DAY, 'close': 12.29}
    view = {'quote': quote, 'classification': classification.validated(value, DAY)}
    assert view['quote'] is quote
    assert view['classification']['state'] == 'unknown'
    assert view['classification']['items'] == []


def test_legacy_current_reference_requires_verified_closure_and_exact_day(archives):
    market = LocalMarket(reference={'topics': [tag()]})
    value = prepare(market)['by_symbol'][A]
    assert value['state'] == 'known' and value['source_descriptor_sha256'] is None
    market.verify_condition_sources = lambda:None
    assert prepare(market)['by_symbol'][A]['state'] == 'unknown'


def test_large_membership_set_is_explicitly_bounded_without_claiming_complete(archives):
    _, save = archives
    rows = [tag(f'{885000+i}.TI', name=f'合成测试概念{i}', kind='concept') for i in range(513)]
    save('market-current', DAY, {'topics': rows})
    item = prepare(LocalMarket())['by_symbol'][A]
    assert len(item['items']) == 512 and item['total_count'] == 513 and item['truncated'] is True
    assert classification.validated(item, DAY) == item


def test_catalog_limit_is_unknown_instead_of_a_partial_success(archives, monkeypatch):
    _, save = archives
    save('market-a', DAY, {'topics': [tag()]})
    save('market-z', DAY, {'topics': [tag(name='另一行业')]})
    monkeypatch.setattr(classification, 'CATALOG_LIMIT', 1)
    value = prepare(LocalMarket())['by_symbol'][A]
    assert value['state'] == 'unknown' and '保护上限' in value['reason']


@pytest.mark.parametrize('symbols', [[A, A], [{}], ['invalid'], [A] * 201])
def test_pool_boundaries_are_rejected_before_source_reads(archives, symbols):
    with pytest.raises(ValueError, match='不重复的有界证券池'):
        prepare(LocalMarket(), symbols=symbols)
