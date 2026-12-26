CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL,
  sitting_id UUID NOT NULL,
  payer_id UUID NOT NULL,
  label TEXT NOT NULL,
  minutes INT NOT NULL,
  amount_paise INT NOT NULL CHECK (amount_paise > 0),
  refunded_paise INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','settled','refunded')),
  method TEXT,
  provider TEXT NOT NULL,
  provider_ref TEXT,
  paid_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- one live payment per sitting: retries of checkout return the same row
CREATE UNIQUE INDEX payments_one_per_sitting ON payments (sitting_id);
CREATE INDEX payments_case_idx ON payments (case_id, created_at);
CREATE INDEX payments_created_idx ON payments (created_at DESC);

-- price breakdown frozen at checkout
CREATE TABLE payment_lines (
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  expert_id UUID NOT NULL,
  expert_name TEXT NOT NULL,
  rate_paise INT NOT NULL,
  PRIMARY KEY (payment_id, expert_id)
);

-- every money movement is one row; balances are sums, nothing is updated in place
CREATE TABLE ledger (
  id BIGSERIAL PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id),
  case_id UUID NOT NULL,
  account TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('charge','expert_share','platform_fee','refund','no_join_expert','no_join_platform')),
  amount_paise INT NOT NULL,
  ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_case_idx ON ledger (case_id);
CREATE INDEX ledger_account_idx ON ledger (account, created_at DESC);

CREATE TABLE payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expert_id UUID NOT NULL,
  case_id UUID NOT NULL,
  amount_paise INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'released' CHECK (status IN ('released','paid')),
  released_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  UNIQUE (expert_id, case_id)
);
CREATE INDEX payouts_status_idx ON payouts (status, released_at);
