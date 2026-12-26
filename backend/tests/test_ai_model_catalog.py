"""Curated GPT choices and per-model admission; fake Keys/transports only."""
import json
import pytest

from app import core
from app.adapters import ai_agent, ai_responses
from app.infrastructure.credentials import CredentialStore
from app.services import ai_service as service
from app.services.ai_catalog import (MODELS, MODEL_CATALOG_VERSION, OPENAI_MODEL_IDS, OPENAI_PRICE_SOURCES,
                                     PRICE_VERSIONS, estimated_nusd, price)
from app.services.ai_runtime import AIRuntime
from test_ai_service import isolated, configure, fake, drive


NEW_MODELS = ('gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol')
EXPECTED = (*NEW_MODELS, 'gpt-6.1-sol', 'gpt-6.1-terra')
RETIRED = ('gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna')


def test_official_common_model_prices_and_order():
    assert OPENAI_MODEL_IDS == EXPECTED
    assert MODEL_CATALOG_VERSION == 'openai-common-models-2026-12-26'
    assert PRICE_VERSIONS == {'openai': 'pricing-2026-12-26', 'deepseek': 'pricing-2026-11-02'}
    # Standard USD/1M text tokens, with 30-minute cache writes.
    expected = [
        ('8', '0.4', '10', '40'), ('8', '0.4', '10', '40'), ('2', '0.1', '2.5', '10'),
        ('2', '0.1', '2.5', '10'), ('1', '0.05', '1.25', '5'),
    ]
    assert [tuple(model[key] for key in ('input', 'cached', 'cache_write', 'output'))
            for model in MODELS['openai']] == expected
    assert OPENAI_PRICE_SOURCES == {model: 'https://developers.openai.com/api/docs/models/'+model for model in EXPECTED}
    assert all(price('openai', model) is None for model in (*RETIRED, 'gpt-4o'))
    assert [model['id'] for model in MODELS['deepseek']] == ['deepseek-flash', 'deepseek-v4-pro']


@pytest.mark.parametrize(('model', 'expected'), [
    ('gpt-6.3-astra', 2668000), ('gpt-6.2-astra', 2668000),
    ('gpt-6.2-sol', 667000), ('gpt-6.1-sol', 667000), ('gpt-6.1-terra', 333500),
])
def test_reviewed_input_cache_and_output_rates(model, expected):
    # 70 uncached input, 20 hits, 10 writes, 50 output tokens.
    assert estimated_nusd('openai', model, 100, 50, 20, 10) == expected


def test_directory_discovery_cannot_expand_gpt_options_or_change_saved_model(isolated):
    client = isolated
    with core.connect() as db:
        db.execute("UPDATE ai_provider_config SET model='gpt-4o',models_json=? WHERE provider_id='openai'",
                   (json.dumps(['gpt-4o', 'embedding-fixture', *RETIRED, *NEW_MODELS, 'gpt-6.1-terra', 'gpt-6.1-sol']),))
    row = next(item for item in client.get('/api/v1/ai/providers').json()['items'] if item['provider_id'] == 'openai')
    assert tuple(item['id'] for item in row['models']) == EXPECTED
    assert {item['price_version'] for item in row['models']} == {'pricing-2026-12-26'}
    for item in row['models']:
        assert item['catalog_version'] == MODEL_CATALOG_VERSION
        assert item['native_search'] == (item['id'] == 'gpt-6.1-sol')
        assert item['standard_text_usd_per_million'] == {
            key: price('openai', item['id'])[key] for key in ('input', 'cached', 'cache_write', 'output')
        }
    assert row['discovered_models'] == [*NEW_MODELS, 'gpt-6.1-terra', 'gpt-6.1-sol']
    assert row['model'] == 'gpt-4o' and row['config_revision'] == 0


@pytest.mark.parametrize('model', (*RETIRED, 'gpt-4o', 'gpt-6.1-sol-2026-10-01', 'gpt-99-future', 'text-embedding-fixture'))
def test_unknown_gpt_rejected_before_key_write_or_config_mutation(isolated, monkeypatch, model):
    client = isolated
    monkeypatch.setattr(CredentialStore, 'save', lambda *args: pytest.fail('unsupported model must not write a Key'))
    response = client.put('/api/v1/ai/providers/openai', json={
        'expected_revision': 0, 'model': model, 'enabled': False, 'api_key': 'fixture-never-saved',
    })
    assert response.status_code == 422 and response.json()['detail']['reason_code'] == 'unsupported_model'
    row = next(item for item in service.providers()['items'] if item['provider_id'] == 'openai')
    assert row['config_revision'] == 0 and row['model'] == 'gpt-6.1-sol' and not row['configured']


@pytest.mark.parametrize('model', EXPECTED)
def test_each_common_model_requires_its_own_saved_key_model_verification(isolated, model):
    client = isolated
    runtime = AIRuntime(fake)
    try:
        row = configure(client, 'openai', model)
        premature = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': row['config_revision'], 'model': model, 'enabled': True,
        })
        assert premature.status_code == 409 and premature.json()['detail']['reason_code'] == 'verification_required'
        verification = client.post('/api/v1/ai/providers/openai/verify', json={
            'expected_revision': row['config_revision'], 'request_key': 'common-model-probe',
        })
        assert verification.status_code == 202
        task = drive(runtime, verification.json()['task_id'])
        assert task['state'] == 'completed' and task['model'] == task['response_model'] == model
        assert task['cost']['price_version'] == 'pricing-2026-12-26'
        row = next(item for item in service.providers()['items'] if item['provider_id'] == 'openai')
        assert row['model'] == model and row['verification']['state'] == 'passed'
        assert row['capabilities']['images'] is True and not row['enabled']
        enabled = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': row['config_revision'], 'model': model, 'enabled': True,
        })
        assert enabled.status_code == 200 and enabled.json()['enabled']
        changed_model = 'gpt-6.3-astra' if model != 'gpt-6.3-astra' else 'gpt-6.1-sol'
        wrong_binding = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': enabled.json()['config_revision'], 'model': changed_model, 'enabled': True,
        })
        assert wrong_binding.status_code == 409 and wrong_binding.json()['detail']['reason_code'] == 'verification_required'
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('model', NEW_MODELS)
def test_new_models_keep_responses_and_stateless_planner_options(model):
    messages = [{'role': 'user', 'content': 'fixture'}]
    req = {'provider_id': 'openai', 'model': model, 'operation': 'verify', 'messages': messages}
    probe = ai_responses.payload_for(req)
    tools = [{'type': 'function', 'name': 'plan_stock_task'}]
    plan = ai_agent.payload_for(req, messages, tools, planning=True)
    for body in (probe, plan):
        assert body['model'] == model and body['store'] is False
        assert body['reasoning'] == {'effort': 'low'}
        assert not {'temperature', 'top_p', 'top_logprobs', 'service_tier'} & body.keys()
    assert probe['text']['format']['strict'] and probe['max_output_tokens'] == 1024
    assert plan['stream'] and plan['include'] == ['reasoning.encrypted_content']
    assert plan['tools'] == tools and plan['tool_choice'] == 'required'


@pytest.mark.parametrize('model', EXPECTED)
def test_only_new_openai_replay_answers_use_frozen_low_verbosity(model):
    req = {'provider_id':'openai', 'model':model, 'agent':True, 'round_protocol':{}}
    original = ai_agent.payload_for(req, [], [])
    assert 'text' not in original
    req['round_protocol']['text_verbosity'] = 'low'
    assert ai_agent.payload_for(req, [], []) == {**original, 'text':{'verbosity':'low'}}
    assert 'text' not in ai_agent.payload_for(req, [], [], planning=True)
    req.update(provider_id='deepseek', model='deepseek-flash')
    assert 'text' not in ai_agent.payload_for(req, [], [])


def test_retired_model_cannot_verify_or_send_even_with_a_frozen_price(isolated, monkeypatch):
    client = isolated
    model = 'gpt-6-astra'
    # Reproduce an upgrade with a previously authorized probe still in the queue.
    with monkeypatch.context() as before:
        before.setitem(MODELS, 'openai', [*MODELS['openai'], {
            'id': model, 'name': 'GPT-6 Astra', 'input': '10', 'cached': '1',
            'cache_write': '12.5', 'output': '50',
        }])
        before.setattr(service, 'OPENAI_MODEL_IDS', (*EXPECTED, model))
        before.setitem(PRICE_VERSIONS, 'openai', 'pricing-2026-11-02')
        row = configure(client, 'openai', model)
        probe = client.post('/api/v1/ai/providers/openai/verify', json={
            'expected_revision': row['config_revision'], 'request_key': 'before-upgrade',
        })
        assert probe.status_code == 202
    runtime = AIRuntime(lambda *_: pytest.fail('retired model must not be sent'))
    try:
        task = drive(runtime, probe.json()['task_id'])
        assert task['state'] == 'failed' and task['reason_code'] == 'unsupported_model'
        assert task['sent_at_ms'] is None and task['cost']['state'] == 'not_sent'
        assert task['model'] == model and task['cost']['price_version'] == 'pricing-2026-11-02'
        rejected = client.post('/api/v1/ai/providers/openai/verify', json={
            'expected_revision': row['config_revision'], 'request_key': 'after-upgrade',
        })
        assert rejected.status_code == 409 and rejected.json()['detail']['reason_code'] == 'unsupported_model'
        saved = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': row['config_revision'], 'model': 'gpt-6.3-astra', 'enabled': False,
        }).json()
        assert saved['configured'] and not saved['enabled']
        assert saved['verification']['state'] != 'passed'
    finally:
        runtime.shutdown()


@pytest.mark.parametrize('retired', ['gpt-4o', 'gpt-6-luna', 'gpt-5.6-sol'])
def test_old_unsupported_configuration_can_be_disabled_but_not_reenabled_or_rekeyed(isolated, monkeypatch, retired):
    client = isolated
    with core.connect() as db:
        db.execute("UPDATE ai_provider_config SET model=?,enabled=1 WHERE provider_id='openai'", (retired,))
    disabled = client.put('/api/v1/ai/providers/openai', json={
        'expected_revision': 0, 'model': retired, 'enabled': False,
        'limits': {'daily_budget_usd': '0.5', 'daily_request_limit': 20, 'timeout_seconds': 45},
    })
    assert disabled.status_code == 200 and disabled.json()['model'] == retired and not disabled.json()['enabled']
    monkeypatch.setattr(CredentialStore, 'save', lambda *args: pytest.fail('retired GPT ID must not accept another Key'))
    for changes in ({'enabled': True}, {'enabled': False, 'api_key': 'fixture-never-saved'}):
        response = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': disabled.json()['config_revision'], 'model': retired, **changes,
        })
        assert response.status_code == 422 and response.json()['detail']['reason_code'] == 'unsupported_model'


def test_changing_supported_gpt_does_not_rewrite_historical_task_model(isolated):
    client = isolated
    runtime = AIRuntime(fake)
    try:
        row = configure(client, 'openai', 'gpt-6.1-sol')
        created = client.post('/api/v1/ai/providers/openai/verify', json={
            'expected_revision': row['config_revision'], 'request_key': 'historical-probe',
        }).json()
        drive(runtime, created['task_id'])
        row = next(item for item in service.providers()['items'] if item['provider_id'] == 'openai')
        with core.connect() as db:
            original_task = tuple(db.execute('SELECT * FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone())
        response = client.put('/api/v1/ai/providers/openai', json={
            'expected_revision': row['config_revision'], 'model': 'gpt-6.3-astra', 'enabled': False,
        })
        assert response.status_code == 200
        with core.connect() as db:
            assert db.execute('SELECT model FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone()[0] == 'gpt-6.1-sol'
            assert tuple(db.execute('SELECT * FROM ai_task WHERE task_id=?', (created['task_id'],)).fetchone()) == original_task
    finally:
        runtime.shutdown()
