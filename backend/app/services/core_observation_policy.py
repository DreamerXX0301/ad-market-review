"""Evidence-based attention, independent of display and quote-sampling limits.

Discovery admits research identities; only a dated structural assessment can
promote attention. This is an explainable research policy, not market leadership
certification, a numeric conviction score or permission to trade.
"""
from copy import deepcopy

VERSION = 'core-observation-attention-v1'
MAX_DISCOVERY_ADOPTIONS = 30
FOCUS_STAGES = frozenset(('focus', 'repair', 'acceleration'))
RISK_STAGES = frozenset(('negative_feedback', 'ebb', 'archived'))


def assess(item, candidate, basis):
    """Return priority plus a stable, dated explanation from frozen analysis.

    A missing/mismatched assessment holds an existing attention decision rather
    than silently turning a data gap into negative price evidence. Newly
    discovered identities remain candidates until their own facts are prepared.
    Archived identities cannot be revived by a new ranking or a forged stage.
    """
    previous = item.get('observation_priority', 'retained')
    previous = previous if previous in ('focus', 'retained') else 'retained'
    prior_basis = None
    prior = item.get('attention_assessment')
    if not isinstance(prior, dict) or prior.get('version') != VERSION:
        prior = (item.get('automation') or {}).get('assessment') or {}
    prior = prior if isinstance(prior, dict) else {}
    if item.get('management') == 'manual':
        # The legacy manual form defaults its display priority to focus. It is
        # not a prior system qualification and cannot occupy an automatic
        # minute slot while its structure is still unknown.
        previous = ('focus' if prior.get('version') == VERSION
                    and (prior.get('state') == 'focus' or prior.get('priority_held') is True) else 'retained')
    if previous=='focus' and prior.get('version')==VERSION:
        prior_basis=prior.get('held_basis_date') or prior.get('basis_date')
    candidate = candidate if isinstance(candidate, dict) else {}
    analysis = candidate.get('basis_analysis') if candidate.get('background_only') is True else candidate.get('analysis')
    analysis = analysis if isinstance(analysis, dict) else {}
    stage = analysis.get('stage') or {}
    stage = stage if isinstance(stage, dict) else {}
    # A correction remains the visible user label. Evaluate the separately
    # retained automatic facts without rewriting that label or its evidence.
    if stage.get('state') == 'manual_override':
        stage = stage.get('automatic_assessment') or {}
        stage = stage if isinstance(stage, dict) else {}
    identity_matches = (candidate.get('instrument_id') == item.get('instrument_id')
                        and ('revision' not in item or candidate.get('revision') == item['revision']))
    valid = (identity_matches and analysis.get('basis_date') == basis and stage.get('basis_date') == basis
             and stage.get('state') == 'observed'
             and stage.get('code') in FOCUS_STAGES | RISK_STAGES | {'trial', 'divergence'})
    known = deepcopy(stage) if valid else None
    held = False
    if item.get('lifecycle') == 'archived':
        state, label, priority = 'risk', '已退出重点，档案保留', 'retained'
        reasons = ['原持续档案已归档；重新出现在发现排序中不恢复原轮次。']
    elif not valid:
        state, label, priority = 'insufficient', '结构资料待核验', previous
        held = priority == 'focus'
        reasons = ['已进入持续候选评估，当前缺少同依据日的完整结构核验；不以30日涨幅代替重点资格。']
        if held:
            reasons.append('暂保留上次重点顺序；缺资料不作为降级或风险解除证据。')
            if prior_basis:
                reasons.append(f'仅沿用{prior_basis}的系统注意力；当前依据日结构仍未核验。')
        if stage.get('basis_date') == basis:
            reasons.extend(str(reason) for reason in (stage.get('reasons') or [])[:2])
    elif stage['code'] in RISK_STAGES:
        state, label, priority = 'risk', '风险跟踪', 'retained'
        reasons = [*(stage.get('reasons') or []), '已核负反馈单独留存；退出重点不删除原档案或失败参照。']
    elif stage['code'] in FOCUS_STAGES:
        state, label, priority = 'focus', '重点观察', 'focus'
        reasons = [*(stage.get('reasons') or []), '以已核价格结构列为重点，不受首页5条展示名额截断。']
    else:
        state, label, priority = 'candidate', '持续候补', 'retained'
        reasons = [*(stage.get('reasons') or []), '保留候选并继续核验结构；尚未取得重点条件，不因涨幅排名靠后漏评。']
    assessment = {'version': VERSION, 'state': state, 'label': label,
                  'basis_date': basis, 'reasons': reasons,
                  'evidence': deepcopy(stage.get('evidence', [])) if valid else [],
                  'core_status': 'unverified', 'priority_held': held,
                  'boundary': '重点是研究注意力分层；市场/题材核心地位与分钟参与资格分别核验。'}
    if held and prior_basis:
        assessment['held_basis_date']=prior_basis
    return priority, assessment, known


def attention_order(item):
    """Deterministic queue order, not another stock-strength score.

    Independent repair deserves the earliest follow-up, followed by verified
    acceleration and structure holding. Code resolves equal evidence classes;
    neither 30-day return nor three/two path quotas determines qualification.
    """
    automation = item.get('automation') or {}
    assessment = automation.get('assessment') or {}
    stage = automation.get('stage')
    state = assessment.get('state')
    if item.get('observation_priority') == 'focus' and state == 'focus':
        order = {'repair': 0, 'acceleration': 1, 'focus': 2}.get(stage, 2)
    elif item.get('observation_priority', 'focus') == 'focus':
        order = 3
    elif state == 'candidate':
        order = 4
    elif state == 'insufficient':
        order = 5
    else:
        order = 6
    return (order, item.get('instrument_id') or '')
