-- v7 "someone else can pay": a relative (often abroad) pays for a family's sittings by link, or
-- gifts credit to someone who hasn't started a case yet

-- a pay link the person who registered the case sends to someone who wants to help
CREATE TABLE sponsors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL,
  owner_id UUID NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sponsors_case_idx ON sponsors (case_id, created_at);

-- money paid ahead: a sponsor's credit for one case, or a gift tied to the receiver's phone.
-- A sitting is paid from credit only when the credit covers it in full
CREATE TABLE credits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('sponsor','gift')),
  case_id UUID,
  sponsor_id UUID REFERENCES sponsors(id),
  recipient_phone TEXT,
  recipient_name TEXT,
  giver_name TEXT NOT NULL,
  giver_phone TEXT,
  message TEXT,
  code TEXT UNIQUE,
  amount_paise INT NOT NULL CHECK (amount_paise > 0),
  used_paise INT NOT NULL DEFAULT 0,
  refunded_paise INT NOT NULL DEFAULT 0,
  method TEXT NOT NULL,
  provider_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (used_paise + refunded_paise <= amount_paise),
  CHECK ((kind = 'sponsor' AND case_id IS NOT NULL AND sponsor_id IS NOT NULL) OR (kind = 'gift' AND recipient_phone IS NOT NULL AND code IS NOT NULL))
);
CREATE INDEX credits_case_idx ON credits (case_id) WHERE kind = 'sponsor';
CREATE INDEX credits_phone_idx ON credits (recipient_phone) WHERE kind = 'gift';

-- who paid each sitting: the owner, a sponsor directly, or credit (a sponsor's or a gift)
ALTER TABLE payments ADD COLUMN payer_kind TEXT NOT NULL DEFAULT 'owner' CHECK (payer_kind IN ('owner','sponsor','credit'));
ALTER TABLE payments ADD COLUMN sponsor_id UUID REFERENCES sponsors(id);
ALTER TABLE payments ADD COLUMN credit_id UUID REFERENCES credits(id);
ALTER TABLE payments ADD COLUMN payer_name TEXT;

-- buying credit is money in without a sitting yet, and a gift has no case yet
ALTER TABLE ledger ALTER COLUMN payment_id DROP NOT NULL;
ALTER TABLE ledger ALTER COLUMN case_id DROP NOT NULL;
ALTER TABLE ledger ADD COLUMN credit_id UUID REFERENCES credits(id);
-- credit_return: unused minutes of a credit-paid sitting go back into that credit (not a cash refund)
ALTER TABLE ledger DROP CONSTRAINT ledger_kind_check;
ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('charge','expert_share','platform_fee','refund','no_join_expert','no_join_platform','forfeit','credit_return'));
