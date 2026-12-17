"""Point-in-time group definitions for the UI, separate from the immutable V2 ranking."""
from collections import defaultdict
from dataclasses import dataclass
import re

from app.services import market_mainline_synthesis as synthesis, review_height

CONSUMER = 'scope:consumption'
ROBOT = 'family:robot'
# Exact, positive reason tags only. Do not infer the cause from a generic tech membership.
CHAINS = {
    'chain:chip': ('半导体', {
        '设备与材料': {'半导体设备', '光刻机', '半导体材料', '光刻胶', '半导体装备'},
        '存储': {'存储芯片', '存储器', '存储涨价'},
        '封装测试': {'先进封装', '芯片封测', '半导体封测'},
        '芯片与制造': {'半导体', '芯片', '芯片设计', '晶圆制造', '模拟芯片', '国产芯片'},
    }),
    'chain:compute': ('算力产业链', {
        '算力服务': {'算力', '算力服务', '算力租赁', 'AI算力', '华为昇腾'},
        '服务器与机房': {'AI服务器', '数据中心', '智算中心'},
        '光互联': {'光模块', 'CPO', '光通信', '光芯片'},
        '散热': {'液冷', '液冷服务器', '液冷散热'},
    }),
    'chain:quantum': ('量子科技', {
        '密码安全': {'抗量子密码', '后量子密码', '量子加密'},
        '通信': {'量子通信', '量子网络'},
        '计算': {'量子计算', '量子芯片'},
        '其他量子': {'量子科技', '量子技术'},
    }),
}
ALIASES = {tag for _, parts in CHAINS.values() for labels in parts.values() for tag in labels}
EXCLUDE = {'大消费', '商业航天', '百货零售', '白酒', '零售', '商贸零售', '餐饮', '旅游酒店', '旅游及酒店',
           '股份回购', '并购重组', '股权激励', '控制权变更', '摘帽', '复牌', '资产出售', '拟收购', '公司更名'}


@dataclass
class Group:
    name: str
    basis: str
    # The key is a stable branch name, not its rank in either snapshot.
    branches: dict[str, set[str]]
    missing: int = 0
    scope: str = ''

    @property
    def codes(self):
        return set().union(*self.branches.values())


def _sets(catalog, point, kind, codes):
    rows = [review_height._roster(catalog, f'fuyao:{kind}:{code}.TI', point['date']) for code in codes]
    if len({(t['membership_date'], t['historical_membership']) for t, _ in rows}) != 1:
        raise ValueError('成员日期不一致')
    return rows[0][0]['membership_date'], [ids for _, ids in rows]


def _consumer(catalog, point, sealed):
    stamp, (food, travel, retail, produce, drink, liquor) = _sets(
        catalog, point, 'industry', ('884168', '881160', '881158', '881134', '881133', '881273'))
    if not food < travel:
        raise ValueError('餐饮与旅游及酒店名册不匹配')
    scope = {'餐饮': food, '景区与酒店等': travel - food, '零售': retail, '食品饮料': produce | drink | liquor}
    if len(set().union(*scope.values())) != sum(map(len, scope.values())):
        raise ValueError('分支交叉')
    return Group('大消费', '冻结行业', {k: ids & sealed for k, ids in scope.items()},
                 scope=f'{stamp} 扶摇名单。餐饮已从旅游及酒店扣除，食品饮料合并食品加工制造、饮料制造和白酒。'), scope


def _robots(catalog, point, sealed, positive, missing):
    stamp, (human, robots) = _sets(catalog, point, 'concept', ('886069', '885517'))
    members = (human | robots) & sealed
    unconfirmed = members - positive
    reason = (f'{stamp} 扶摇名单。两份概念名单重合股只归入人形。只计同档原因明确提及机器人或具身智能的封板股。'
              f'名单内另有 {len(unconfirmed)} 只未计入。')
    return Group('机器人', '名单与原因', {'人形机器人': human & positive,
                                      '其他机器人': (robots - human) & positive},
                 missing=len(members & missing), scope=reason)


def _industry_names(catalog, point):
    """Only same-source broad industries. Unclear membership stays unclassified."""
    names = defaultdict(set)
    for key in catalog:
        if not key.startswith('fuyao:industry:881'):
            continue
        try:
            topic, ids = review_height._roster(catalog, key, point['date'])
            for code in ids:
                names[code].add(topic['name'][:30])
        except review_height.UNVERIFIED:
            continue
    return {code: next(iter(v)) for code, v in names.items() if len(v) == 1}


def classify(catalog, point, stocks, industries):
    """One owner per branch inside a theme. Themes may independently share a stock."""
    sealed = set(stocks)
    missing, positive = set(), set()
    tags = defaultdict(set)
    shared = {}
    groups = {key: Group(name, '涨停原因', {label: set() for label in parts})
              for key, (name, parts) in CHAINS.items()}
    classified = synthesis.classify_source_reasons({code: stock['reason'] for code, stock in stocks.items()})
    for code, stock in stocks.items():
        reason = stock['reason']
        if not synthesis.has_source_reason(reason):
            missing.add(code)
            continue
        primary, directions = classified[code]
        if primary and primary[0] == ROBOT:
            positive.add(code)
        explicit = {tag for _, _, _, labels in directions for tag in labels}
        for key, (_, parts) in CHAINS.items():
            for label, labels in parts.items():
                if explicit & labels:
                    groups[key].branches[label].add(code)
                    break
        for key, title, _, _ in directions:
            if (title in ALIASES or title in EXCLUDE or len(title) > 16
                    or re.search('回购|业绩|股权激励|重组|国资|增持|扭亏|减持', title)):
                continue
            shared[key] = title
            tags[key].add(code)
    # Keep singleton tags for comparing a formerly or subsequently active theme.
    for key, ids in tags.items():
        members = defaultdict(set)
        for code in ids:
            members[industries.get(code, '行业待核')].add(code)
        groups[key] = Group(shared[key], '共同原因', dict(members))
    for g in groups.values():
        g.missing = len(missing)
    scope = None
    try:
        groups[CONSUMER], scope = _consumer(catalog, point, sealed)
    except review_height.UNVERIFIED:
        pass
    try:
        groups[ROBOT] = _robots(catalog, point, sealed, positive, missing)
    except review_height.UNVERIFIED:
        pass
    return groups, scope, len(missing)
