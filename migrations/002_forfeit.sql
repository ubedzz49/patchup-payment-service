-- a family that goes silent after day 30 forfeits paid sittings that weren't held (Ubed 12-27)
ALTER TABLE ledger DROP CONSTRAINT ledger_kind_check;
ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('charge','expert_share','platform_fee','refund','no_join_expert','no_join_platform','forfeit'));
