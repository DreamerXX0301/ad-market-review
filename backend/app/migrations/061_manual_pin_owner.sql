-- 开盘基线按归属替换引用，同一股票的基准和风险锚可能指向不同快照。
CREATE INDEX manual_pin_owner ON retention_pin(owner_id) WHERE owner_kind='manual';
