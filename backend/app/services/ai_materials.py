"""Prepare an explicit, one-turn selection without copying file bodies to clients."""
from app.services import ai_attachments as files
from app.services.ai_agent_protocol import history_items
from app.services.ai_scope import is_greeting


def recent(rows):
    # The four-message limit applies before filtering, so removing an
    # untrusted answer cannot pull an older upload back into the window.
    window = [row for row in rows if row['state'] == 'completed' and
              (row['task_state'] in (None,'completed') or row['sent_at_ms'] is not None)][-4:]
    uploads = {row['task_id'] for row in rows if row.get('attachments')}
    return [row for row in window if row['role'] == 'user' or (
        row['task_id'] not in uploads and not row.get('used_files')
        and row.get('review_state') not in ('conflict','review'))]


def options(rows):
    items, excerpted = history_items(recent(rows))
    ids = {item.get('_attachment_message_id') for item in items}
    return {
        'last_message_id':rows[-1]['message_id'] if rows else None,
        'recent_messages':len(items), 'excerpted':excerpted,
        'files':[{'message_id':row['message_id'], **meta,
                  'eligible':row['message_id'] in ids and row['task_state'] in (None,'completed')}
                 for row in rows for meta in files.safe_fields(row.get('attachments') or [])],
    }


def select(history, payload, prepared, text):
    """Validate both parts of each ref. Never select a file by name or hash alone."""
    chosen = payload.get('history_files', [])
    only_current = payload.get('only_current', False)
    continuation = bool(payload.get('continue_from_message_id'))
    if continuation and (only_current or chosen):
        files.fail('attachment_continuation')
    if only_current and chosen:
        files.fail('attachment_selection')
    if only_current or (not continuation and not prepared and not chosen and is_greeting(text)
                        and any(row.get('attachments') for row in history)):
        return []
    requested = {(item['message_id'], item['attachment_id']) for item in chosen}
    if len(requested) != len(chosen):
        files.fail('attachment_duplicate')
    selected = list(prepared)
    filtered = []
    for row in history:
        picked = [item for item in row.get('attachments', ())
                  if (row['message_id'],item['attachment_id']) in requested]
        selected.extend(picked)
        filtered.append({**row, 'attachments':picked})
    if len(selected) != len(prepared) + len(requested):
        files.fail('attachment_selection', 409)
    if len(selected) != len({item['attachment_id'] for item in selected}):
        files.fail('attachment_duplicate')
    if len(selected) > files.MAX_FILES or sum(item['size'] for item in selected)>files.MAX_ROUND_BYTES:
        files.fail('attachment_too_large')
    if sum(len(item.get('text','').encode()) for item in selected)>files.MAX_TEXT_BYTES:
        files.fail('attachment_text_limit')
    return filtered


def bind(request, history, payload, message_id, prepared, total=0):
    if payload.get('local_sources_only') is True:
        request['local_sources_only'] = True
        prompt = request['round_protocol']['system_prompt']+'\n本次只允许查询站内资料，不得申请网络检索。'
        request['round_protocol']['system_prompt'] = prompt
        request['seed_messages'][0]['content'] = prompt
    files.enrich_request(request,history,message_id,prepared)
    old = [{'message_id':binding['message_id'], 'attachment_id':file['attachment_id']}
           for binding in request['attachment_bindings'] if binding['message_id'] != message_id
           for file in binding['attachments']]
    if len(old) != len(payload.get('history_files', [])):
        # The byte window or an earlier observation may exclude a chosen
        # message after eligibility was calculated. Never silently drop it.
        files.fail('attachment_window', 409)
    later = sum(file['size'] for binding in request['attachment_bindings']
                if binding['message_id']!=message_id for file in binding['attachments'])
    if total:
        request['history_window']['attachments_omitted'] = later < total
    request['materials'] = {
        'only_current':bool(payload.get('only_current')),
        'local_sources_only':bool(request.get('local_sources_only') or request.get('continue_from_message_id')
                                  or request['page_anchor'].get('market_stage')),
        'history_files':old,
        'new_file_count':len(prepared),
        'historical_file_count':len(old),
        'history_file_bytes':later,
        'excluded_history_file_bytes':total-later,
        'included_messages':request['history_window']['included_messages'],
        'excerpted':request['history_window']['excerpted'],
        'history_excluded_by_date':bool(request['page_anchor'].get('history_excluded_by_date')),
        'continued':bool(request.get('continue_from_message_id')),
    }
    return request
