"""Name policy and theme evidence. Never infer membership from a stock name."""

import re
from functools import lru_cache

# 不读任何收益、股票代码、案例日期或事后走势。名称的边界用 fullmatch，
# 避免误伤跨境支付、互联网金融等与交易或持股标签字面相近的业务方向。
STYLE = (
    (
        "交易资格",
        r"融资融券|融资标的|融券标的|(?:沪|深|沪深|港)股通(?:标的)?|陆股通(?:标的)?|转融通(?:标的)?",
    ),
    (
        "交易状态",
        r"\*?ST(?:板块|股)?|摘帽|退市(?:整理)?(?:股|板块)?|(?:新股与|注册制|科创|创业板|北交所)?次新股|新股",
    ),
    (
        "业绩或公告属性",
        r"(?:\d{2,4}年?)?(?:一季报|中报|半年报|三季报|年报|业绩)(?:预增|预减|扭亏|预告|预亏|续盈)|举牌|股权转让(?:\(并购重组\))?",
    ),
    (
        "股东或参股属性",
        r"(?:国家大基金|证金|社保|汇金|机构|QFII|基金|险资)(?:重仓|持股)(?:股)?|参股(?:券商|银行|保险|期货)",
    ),
    (
        "风格或指数篮子",
        r"高股息(?:精选)?|中字头股票|同花顺.*(?:\d+|指数)|中国AI50|超级品牌|专精特新|独角兽概念|人民币贬值受益",
    ),
)

# 名称归类只帮助对照，不参与板块强弱排序或个股入选。宽口径可以在原型里拆去或扩展。
FAMILY_RULES = [
    ("华为", "华为|鸿蒙"),
    ("机器人", "机器人|减速器|灵巧手|机器视觉"),
    ("医药", "医药|化学制药|医疗|生物制品|中药|创新药|疫苗|仿制药|原料药|CAR-T|CRO概念|细胞免疫|减肥药"),
    ("农业", "农业|农产品|乡村振兴|粮食|玉米|转基因|种业|大豆|农机"),
    ("芯片", "半导体|芯片|集成电路|先进封装|光刻机|光刻胶|存储器"),
    ("算力", "算力|数据中心|液冷服务器|东数西算"),
    ("文旅", "旅游|酒店|景点|景区|免税店"),
    ("航天", "卫星|商业航天|航天装备|航天航空"),
    ("锂电", "锂电|固态电池|正极材料|负极材料|电解液|电池回收"),
    ("稀土", "稀土|永磁"),
    ("酒类", "白酒|啤酒|酿酒|葡萄酒"),
    ("智能终端", "智能音箱|智能穿戴|智能眼镜|AI眼镜|AIPC|AI手机"),
]
SYNONYMS = {
    "华为概念": ["Huawei"],
    "华为昇腾": ["昇腾", "Ascend"],
    "海南自贸区": ["海南自贸港", "海南自由贸易港"],
    "AI眼镜": ["智能眼镜", "AI 眼镜"],
    "华为海思概念股": ["海思", "HiSilicon"],
    "鸿蒙概念": ["HarmonyOS"],
    "华为鲲鹏": ["鲲鹏", "Kunpeng"],
    "华为欧拉": ["openEuler"],
    "华为数字能源": ["华为数字电源"],
    "华为汽车": ["鸿蒙智行"],
    "人形机器人": ["人形机器人"],
    "东数西算(算力)": ["东数西算", "算力"],
    "创新药": ["创新药物"],
    "农业种植": ["种植业"],
    "医疗服务": ["医疗服务"],
    "旅游及酒店": ["旅游", "酒店"],
    "中药": ["中医药", "中成药"],
}
FAMILY_WORDS = {
    "华为": ["华为", "鸿蒙", "昇腾", "鲲鹏", "海思", "Huawei", "HiSilicon", "Kunpeng", "HarmonyOS", "Ascend"],
    "农业": ["粮食", "农业", "种业", "玉米", "大豆", "农机"],
    "医药": ["疫苗", "医药", "中药", "药品", "医疗", "制药", "生物制品", "CRO", "CXO", "新药"],
    "机器人": ["机器人", "工业机器人", "人形机器人", "机器视觉", "灵巧手", "减速器"],
}


def norm(name):
    return re.sub(r"概念股?$", "", name).strip()


def tokens(name):
    clean = norm(name)
    items = re.split("[()（）]", clean)
    terms = [clean] + [norm(v).strip() for v in items if len(v.strip()) >= 2] + SYNONYMS.get(name, [])
    return sorted({t for t in terms if len(t) >= 2}, key=lambda t: (-len(t), t))


@lru_cache(2048)
def compile_words(words):
    def word(x):
        if x == "海思":
            return "海思(?!科)"
        if x.isascii():
            return r"(?<![a-zA-Z0-9])" + re.escape(x) + r"(?![a-zA-Z0-9])"
        return re.escape(x)

    return re.compile("|".join(word(t) for t in words) or "(?!)", re.IGNORECASE)


def category(code, kind):
    return "concept" if kind == "concept" else "branch" if code.startswith("884") else "industry"


def scopes(topics):
    roster = {k: t["symbols"] for k, t in topics.items() if t["complete"]}
    industries = [v for k, v in roster.items() if category(k, topics[k]["kind"]) == "industry"]
    size = len(frozenset().union(*(v for k, v in roster.items() if not k.startswith("884"))))
    result = {}
    for k, row in topics.items():
        kind, title = category(k, row["kind"]), row["name"]
        owners = row["symbols"]
        reason = ""
        if kind == "concept":
            for label, pattern in STYLE:
                if re.fullmatch(pattern, title, re.IGNORECASE):
                    kind, reason = "attribute", label
                    break
            if kind == "concept" and size and k in roster:
                if len(owners) * 10 >= size:
                    kind, reason = "parent", "成员覆盖至少一成样本"
                elif (
                    len(owners) * 20 >= size
                    and industries
                    and sum(sorted((len(owners & s) for s in industries), reverse=True)[:3]) * 4 < len(owners)
                ):
                    kind, reason = "parent", "覆盖至少 5%，前三行业合计不足 25%"
        elif title == "综合" or title.startswith("其他"):
            kind, reason = "residual", "综合或其他分类"
        result[k] = (kind, reason)
    return result


def family(name):
    for label, expression in FAMILY_RULES:
        if re.search(expression, name, re.IGNORECASE):
            return label
    return None


def terms(reason, broad):
    result = set()
    for part in re.split("[+＋、；;]", reason or ""):
        t = re.sub(r"""["“”'‘’\s]""", "", part)
        if re.fullmatch(r"冰雪(?:工程|经济|产业|旅游(?:保障)?|消费|运动|文旅|概念)?", t):
            t = "冰雪"
        elif re.fullmatch(r"羊字辈|羊年(?:概念)?|生肖羊", t):
            t = "羊字辈"
        elif re.fullmatch(r"东方(?:系|概念|字辈)?", t):
            t = "东方系"
        if (
            not 2 <= len(t) <= 16
            or t in broad
            or re.search(
                "国资|国企|实控人|回购|业绩|预增|扭亏|增持|摘帽|ST|摘星|重整|拟收购|中标|订单|公告|"
                "涨停|连板|地天板|股权|减亏|季报|年报|中报|次新|分红|重组|转让|定增|复牌|超跌|低价|"
                "融资融券|沪股通|深股通|主板|央企|子公司|可转债|参股公司|人气股|风险警示|退市|清算|实控权|控制权",
                t,
                re.IGNORECASE,
            )
        ):
            continue
        result.add(t)
    return result
