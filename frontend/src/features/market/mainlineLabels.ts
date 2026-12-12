export const stages: Record<string, string> = {
  found: "发现候选",
  tracking: "已跟踪",
  diffusion: "已扩散",
  acceleration: "已加速",
  retreat: "退潮",
};

export const changes: Record<string, string> = {
  found: "首次发现独立响应",
  confirmed: "接力首次确认",
  diffusion: "独立上涨范围持续增加",
  acceleration: "相对强度与独立广度加速",
  divergence: "同轮分歧待核",
  same_wave_repair: "同波修复",
  leader_risk: "跟踪股负反馈",
  core_change: "跟踪股更替",
  late_join: "后发响应",
  retreat: "两次完整收盘核验退潮",
  repair_watch: "退潮后出现修复迹象",
  second_wave: "新证据确认二波",
  expired: "跟踪到期",
};

export const exits: Record<string, string> = {
  idle_sessions: "5 个已核市场交易日无新增有效接力",
  max_sessions: "达到单轮 10 个已核市场交易日上限",
  two_weak_closes: "连续两个正式收盘广度走弱，且有跟踪股负反馈、接力不足",
};

export const riskLabels: Record<string, string> = {
  ma10_break: "正式收盘跌破 MA10",
  open_and_weak: "放量开板后走弱",
  price_weak: "相对价格显著走弱",
};
