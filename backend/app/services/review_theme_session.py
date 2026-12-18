"""One theme in a single frozen snapshot. Shared comparison rules for adjacent sessions."""
from collections import Counter
from dataclasses import dataclass

from app.services import review_theme_map as mapping, review_themes as themes


@dataclass
class Session:
    snapshot: themes.Snapshot
    key: str

    def __post_init__(self):
        group = self.snapshot.groups.get(self.key)
        self.missing = group.missing if group else self.snapshot.missing
        self.partial = bool(self.missing or (not group and self.key in (mapping.CONSUMER, mapping.ROBOT)))
        self.branch = {k: name for name, ids in group.branches.items() for k in ids} if group else {}
        self.counts = Counter(self.branch.values())
        self.ambiguous = any(k in themes.UNSPECIFIED for k in self.counts)
        self.order = sorted(self.counts, key=lambda name: (-self.counts[name], name))
        self.ids = set(self.branch)
        self.stocks = self.snapshot.stocks
        self.ordered = sorted(self.ids, key=lambda k: (-self.height(k), k))
        self.peak = self.height(self.ordered[0]) if self.ids else 0
        self.tops = [k for k in self.ordered if self.height(k) == self.peak]
        self.close = self.snapshot.point['slot'] == 'close'

    def height(self, code):
        return self.stocks[code]['height']

    def disputed_close(self, code):
        """Only this close's verified price conflict can override an absent pool entry."""
        return self.close and code not in self.stocks and code in self.snapshot.feedback_conflicts

    def stock(self, code):
        return dict(name=self.stocks[code]['name'] or code, instrument_id=code,
                    height=self.height(code), branch=self.branch[code])

    def lead(self):
        if not self.order or self.partial:
            return None
        top = self.order[0]
        if top in themes.UNSPECIFIED or (len(self.order) > 1 and self.counts[top] == self.counts[self.order[1]]):
            return None
        return top

    def summary(self):
        tallies = Counter(self.height(k) for k in self.ids)
        return dict(sealed=len(self.ids), highest=self.peak, first=tallies[1], second=tallies[2],
                    high=len(self.ids)-tallies[1]-tallies[2], partial=self.partial,
                    leaders=[self.stock(k) for k in self.tops[:3]], top_count=len(self.tops))

    def name_check(self):
        """Sensitivity to archived names only. This does not classify official risk status."""
        lead = self.lead()
        if not lead:
            return None
        flagged = [k for k in self.ids if (self.stocks[k]['name'] or '').upper().startswith(('ST', '*ST'))]
        other = self.counts.copy()
        other.subtract(self.branch[k] for k in flagged)
        if flagged and other[lead] <= max((n for k, n in other.items() if k != lead), default=0):
            return f"{self.snapshot.point['date'][5:]} 去掉简称带 ST 前缀的 {len(flagged)} 只后，{lead}不再独自领先。"
        return None


def issue(prev, today):
    if today.partial or prev.partial:
        scope = '机器人名单内' if today.key == mapping.ROBOT else '全档'
        gaps = [f'{label} {s.missing} 只' for label, s in (('前收', prev), ('本档', today)) if s.missing]
        problem = f"{scope}封板股缺原因（{'、'.join(gaps)}）" if gaps else '题材名单缺失'
        return '归因不全', problem + '，暂不判断退出或接力。'
    if prev.ambiguous or today.ambiguous:
        return '分支待核', '部分封板股的行业不能唯一确定，暂不判断分支接力。'
    both = (prev.ids | today.ids) & today.stocks.keys() & prev.stocks.keys()
    if any(prev.branch.get(k) != today.branch.get(k) for k in both):
        return '归因变化', '有股票两日均封板，但题材或所属分支发生变化，暂不判断接力。'
    if any(today.height(k) != prev.height(k) + 1 for k in both):
        return '板高待核', '连续封板股的板数不连贯，暂不计算晋级。'
    return None
