-- ADR-0088: referral program. A learner invites others with a personal code; for every payment of
-- an invited learner's subscription (up to the program's limit) the inviter earns a fixed
-- commission. Money moves only through the SECURITY DEFINER functions below and the triggers on
-- subscription payments; the application role reads, never writes, the ledger.

CREATE TABLE commerce.referral_programs (
  organization_id uuid PRIMARY KEY
    REFERENCES organizations.organizations(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  commission_minor integer NOT NULL CHECK (commission_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- A referred learner earns commissions for at most this many subscription payments.
  max_paid_months integer NOT NULL CHECK (max_paid_months BETWEEN 1 AND 120),
  -- A commission becomes withdrawable only after this many days, so a refund can still cancel it.
  hold_days integer NOT NULL CHECK (hold_days BETWEEN 0 AND 90),
  min_payout_minor integer NOT NULL CHECK (min_payout_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commerce.referral_codes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL
    REFERENCES organizations.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[0-9a-f]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id),
  UNIQUE (organization_id, id),
  UNIQUE (code)
);

-- First touch wins and never changes: one inviter per invited learner.
CREATE TABLE commerce.referrals (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL
    REFERENCES organizations.organizations(id) ON DELETE CASCADE,
  referrer_user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  referred_user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  code_id uuid NOT NULL,
  attributed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, code_id)
    REFERENCES commerce.referral_codes(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, referred_user_id),
  UNIQUE (organization_id, id),
  CHECK (referrer_user_id <> referred_user_id)
);

CREATE INDEX referrals_referrer_idx
  ON commerce.referrals (organization_id, referrer_user_id, attributed_at DESC);

CREATE TABLE commerce.referral_payout_requests (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL
    REFERENCES organizations.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Where to send the money, written by the learner (name and phone or card). Operator-only reading.
  details text NOT NULL CHECK (char_length(details) BETWEEN 4 AND 200),
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'paid', 'rejected')),
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  resolved_by_user_id uuid REFERENCES identity.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK ((status = 'requested') = (resolved_at IS NULL))
);

-- One open request per learner at a time.
CREATE UNIQUE INDEX referral_payout_requests_one_open_key
  ON commerce.referral_payout_requests (organization_id, user_id)
  WHERE status = 'requested';

CREATE INDEX referral_payout_requests_user_idx
  ON commerce.referral_payout_requests (organization_id, user_id, created_at DESC);

-- The ledger below points at a payment by its tenant-scoped identity.
ALTER TABLE commerce.subscription_payments
  ADD CONSTRAINT subscription_payments_org_id_key UNIQUE (organization_id, id);

-- Append-only ledger: commissions and payout reservations are positive or negative entries, and
-- a balance is their sum. A reversal entry copies the available_at of the commission it cancels,
-- so the pair nets to zero both while held and after.
CREATE TABLE commerce.referral_ledger (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL
    REFERENCES organizations.organizations(id) ON DELETE CASCADE,
  referrer_user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('commission', 'reversal', 'payout', 'payout_return')),
  amount_minor integer NOT NULL CHECK (amount_minor <> 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  referral_id uuid,
  subscription_payment_id uuid,
  payout_request_id uuid,
  reverses_entry_id uuid,
  available_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, referral_id)
    REFERENCES commerce.referrals(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, subscription_payment_id)
    REFERENCES commerce.subscription_payments(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payout_request_id)
    REFERENCES commerce.referral_payout_requests(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  CHECK ((kind IN ('commission', 'payout_return')) = (amount_minor > 0)),
  CHECK (kind <> 'commission' OR (referral_id IS NOT NULL AND subscription_payment_id IS NOT NULL)),
  CHECK (kind NOT IN ('payout', 'payout_return') OR payout_request_id IS NOT NULL),
  CHECK (kind <> 'reversal' OR reverses_entry_id IS NOT NULL)
);

CREATE UNIQUE INDEX referral_ledger_one_commission_per_payment_key
  ON commerce.referral_ledger (subscription_payment_id) WHERE kind = 'commission';
CREATE UNIQUE INDEX referral_ledger_one_reversal_per_entry_key
  ON commerce.referral_ledger (reverses_entry_id) WHERE kind = 'reversal';
CREATE UNIQUE INDEX referral_ledger_one_payout_per_request_key
  ON commerce.referral_ledger (payout_request_id) WHERE kind = 'payout';
CREATE UNIQUE INDEX referral_ledger_one_return_per_request_key
  ON commerce.referral_ledger (payout_request_id) WHERE kind = 'payout_return';

CREATE INDEX referral_ledger_referrer_idx
  ON commerce.referral_ledger (organization_id, referrer_user_id, available_at);

-- The application reads everything in its tenant. Only the program terms are written directly
-- (operator, `commerce.manage`); codes, attribution, ledger and payouts move through functions.
GRANT SELECT, INSERT ON commerce.referral_programs TO platform_app;
GRANT UPDATE (active, commission_minor, currency, max_paid_months, hold_days, min_payout_minor, updated_at)
  ON commerce.referral_programs TO platform_app;
GRANT SELECT ON commerce.referral_codes TO platform_app;
GRANT SELECT ON commerce.referrals TO platform_app;
GRANT SELECT ON commerce.referral_payout_requests TO platform_app;
GRANT SELECT ON commerce.referral_ledger TO platform_app;

ALTER TABLE commerce.referral_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.referral_payout_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.referral_ledger ENABLE ROW LEVEL SECURITY;

CREATE POLICY referral_programs_app_tenant_policy
  ON commerce.referral_programs FOR ALL TO platform_app
  USING (organization_id = platform_internal.current_organization_id())
  WITH CHECK (organization_id = platform_internal.current_organization_id());

CREATE POLICY referral_codes_app_tenant_policy
  ON commerce.referral_codes FOR SELECT TO platform_app
  USING (organization_id = platform_internal.current_organization_id());

CREATE POLICY referrals_app_tenant_policy
  ON commerce.referrals FOR SELECT TO platform_app
  USING (organization_id = platform_internal.current_organization_id());

CREATE POLICY referral_payout_requests_app_tenant_policy
  ON commerce.referral_payout_requests FOR SELECT TO platform_app
  USING (organization_id = platform_internal.current_organization_id());

CREATE POLICY referral_ledger_app_tenant_policy
  ON commerce.referral_ledger FOR SELECT TO platform_app
  USING (organization_id = platform_internal.current_organization_id());

-- The organization id for a public slug, so a learner who is not a member yet can still use a
-- referral code. Same resolver as the public catalog reads (000034).
CREATE OR REPLACE FUNCTION commerce.referral_organization_id(p_organization_slug text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT organizations.resolve_active_public_organization_id(p_organization_slug)
$$;

REVOKE ALL ON FUNCTION commerce.referral_organization_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.referral_organization_id(text) TO platform_app;

-- The learner's code, created on first use.
CREATE OR REPLACE FUNCTION commerce.ensure_referral_code(
  p_organization_id uuid,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  existing text;
  candidate text;
  attempts integer := 0;
BEGIN
  SELECT code INTO existing
    FROM commerce.referral_codes
   WHERE organization_id = p_organization_id AND user_id = p_user_id;
  IF FOUND THEN
    RETURN existing;
  END IF;

  LOOP
    attempts := attempts + 1;
    candidate := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
    BEGIN
      INSERT INTO commerce.referral_codes (organization_id, user_id, code)
      VALUES (p_organization_id, p_user_id, candidate);
      RETURN candidate;
    EXCEPTION WHEN unique_violation THEN
      -- Either the learner's code appeared concurrently or the random code collided.
      SELECT code INTO existing
        FROM commerce.referral_codes
       WHERE organization_id = p_organization_id AND user_id = p_user_id;
      IF FOUND THEN
        RETURN existing;
      END IF;
      IF attempts >= 8 THEN
        RAISE EXCEPTION 'could not allocate a referral code' USING ERRCODE = '55000';
      END IF;
    END;
  END LOOP;
END
$$;

REVOKE ALL ON FUNCTION commerce.ensure_referral_code(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.ensure_referral_code(uuid, uuid) TO platform_app;

-- Records who invited the learner. First touch wins; a learner who already paid cannot be
-- attributed afterwards, and nobody can invite themselves.
CREATE OR REPLACE FUNCTION commerce.attach_referral(
  p_organization_id uuid,
  p_referred_user_id uuid,
  p_code text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  code_row commerce.referral_codes%ROWTYPE;
  inserted uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM commerce.referral_programs
     WHERE organization_id = p_organization_id AND active
  ) THEN
    RETURN 'program_off';
  END IF;

  IF EXISTS (
    SELECT 1 FROM commerce.referrals
     WHERE organization_id = p_organization_id AND referred_user_id = p_referred_user_id
  ) THEN
    RETURN 'already_attached';
  END IF;

  SELECT * INTO code_row
    FROM commerce.referral_codes
   WHERE organization_id = p_organization_id AND code = p_code;
  IF NOT FOUND THEN
    RETURN 'invalid_code';
  END IF;

  IF code_row.user_id = p_referred_user_id THEN
    RETURN 'self_referral';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM commerce.subscription_payments payment
      JOIN commerce.subscriptions subscription
        ON subscription.organization_id = payment.organization_id
       AND subscription.id = payment.subscription_id
     WHERE payment.organization_id = p_organization_id
       AND subscription.user_id = p_referred_user_id
  ) THEN
    RETURN 'already_paying';
  END IF;

  INSERT INTO commerce.referrals (
    organization_id, referrer_user_id, referred_user_id, code_id
  )
  VALUES (p_organization_id, code_row.user_id, p_referred_user_id, code_row.id)
  ON CONFLICT (organization_id, referred_user_id) DO NOTHING
  RETURNING id INTO inserted;

  RETURN CASE WHEN inserted IS NULL THEN 'already_attached' ELSE 'attached' END;
END
$$;

REVOKE ALL ON FUNCTION commerce.attach_referral(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.attach_referral(uuid, uuid, text) TO platform_app;

-- Every applied subscription payment of an invited learner earns the inviter one commission,
-- until the program's limit. The unique index makes a repeated payment a no-op.
CREATE OR REPLACE FUNCTION commerce.accrue_referral_commission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  payer uuid;
  referral commerce.referrals%ROWTYPE;
  program commerce.referral_programs%ROWTYPE;
  earned integer;
  entry_id uuid;
BEGIN
  SELECT user_id INTO payer
    FROM commerce.subscriptions
   WHERE organization_id = NEW.organization_id AND id = NEW.subscription_id;

  SELECT * INTO referral
    FROM commerce.referrals
   WHERE organization_id = NEW.organization_id AND referred_user_id = payer;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT * INTO program
    FROM commerce.referral_programs
   WHERE organization_id = NEW.organization_id AND active;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO earned
    FROM commerce.referral_ledger
   WHERE organization_id = NEW.organization_id
     AND referral_id = referral.id
     AND kind = 'commission';
  IF earned >= program.max_paid_months THEN
    RETURN NEW;
  END IF;

  INSERT INTO commerce.referral_ledger (
    organization_id, referrer_user_id, kind, amount_minor, currency,
    referral_id, subscription_payment_id, available_at
  )
  VALUES (
    NEW.organization_id, referral.referrer_user_id, 'commission',
    program.commission_minor, program.currency, referral.id, NEW.id,
    NEW.paid_at + make_interval(days => program.hold_days)
  )
  ON CONFLICT (subscription_payment_id) WHERE kind = 'commission' DO NOTHING
  RETURNING id INTO entry_id;

  IF entry_id IS NOT NULL THEN
    INSERT INTO events.outbox (
      organization_id, event_name, event_version, aggregate_type, aggregate_id,
      actor_user_id, payload, metadata, idempotency_key
    )
    VALUES (
      NEW.organization_id, 'referral.commission_accrued', 1, 'referral', referral.id,
      NULL,
      jsonb_build_object(
        'organizationId', NEW.organization_id,
        'referralId', referral.id,
        'referrerUserId', referral.referrer_user_id,
        'ledgerEntryId', entry_id,
        'amountMinor', program.commission_minor,
        'currency', program.currency
      ),
      '{}'::jsonb,
      'referral-commission:' || entry_id::text
    );
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION commerce.accrue_referral_commission() FROM PUBLIC;

CREATE TRIGGER subscription_payments_50_accrue_referral
AFTER INSERT ON commerce.subscription_payments
FOR EACH ROW EXECUTE FUNCTION commerce.accrue_referral_commission();

-- A refunded or charged-back subscription cancels the commissions earned from its payments.
CREATE OR REPLACE FUNCTION commerce.reverse_referral_commissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO commerce.referral_ledger (
    organization_id, referrer_user_id, kind, amount_minor, currency,
    referral_id, reverses_entry_id, available_at
  )
  SELECT entry.organization_id, entry.referrer_user_id, 'reversal', -entry.amount_minor,
         entry.currency, entry.referral_id, entry.id, entry.available_at
    FROM commerce.referral_ledger entry
    JOIN commerce.subscription_payments payment
      ON payment.organization_id = entry.organization_id
     AND payment.id = entry.subscription_payment_id
   WHERE entry.organization_id = NEW.organization_id
     AND payment.subscription_id = NEW.id
     AND entry.kind = 'commission'
  ON CONFLICT (reverses_entry_id) WHERE kind = 'reversal' DO NOTHING;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION commerce.reverse_referral_commissions() FROM PUBLIC;

CREATE TRIGGER subscriptions_50_reverse_referral
AFTER UPDATE OF status ON commerce.subscriptions
FOR EACH ROW
WHEN (NEW.status = 'revoked' AND OLD.status IS DISTINCT FROM 'revoked')
EXECUTE FUNCTION commerce.reverse_referral_commissions();

-- Reserves the money at once (a negative ledger entry), so it cannot be asked for twice.
CREATE OR REPLACE FUNCTION commerce.request_referral_payout(
  p_organization_id uuid,
  p_user_id uuid,
  p_amount_minor integer,
  p_details text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  program commerce.referral_programs%ROWTYPE;
  available integer;
  request_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_organization_id::text || ':' || p_user_id::text, 0)
  );

  SELECT * INTO program
    FROM commerce.referral_programs
   WHERE organization_id = p_organization_id AND active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'referral program is not active' USING ERRCODE = '55000';
  END IF;

  IF p_amount_minor < program.min_payout_minor THEN
    RAISE EXCEPTION 'below the minimum payout' USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(sum(amount_minor), 0)::integer INTO available
    FROM commerce.referral_ledger
   WHERE organization_id = p_organization_id
     AND referrer_user_id = p_user_id
     AND available_at <= now();
  IF p_amount_minor > available THEN
    RAISE EXCEPTION 'insufficient available balance' USING ERRCODE = '23514';
  END IF;

  INSERT INTO commerce.referral_payout_requests (
    organization_id, user_id, amount_minor, currency, details
  )
  VALUES (p_organization_id, p_user_id, p_amount_minor, program.currency, p_details)
  RETURNING id INTO request_id;

  INSERT INTO commerce.referral_ledger (
    organization_id, referrer_user_id, kind, amount_minor, currency,
    payout_request_id, available_at
  )
  VALUES (
    p_organization_id, p_user_id, 'payout', -p_amount_minor, program.currency,
    request_id, now()
  );

  INSERT INTO events.outbox (
    organization_id, event_name, event_version, aggregate_type, aggregate_id,
    actor_user_id, payload, metadata, idempotency_key
  )
  VALUES (
    p_organization_id, 'referral.payout_requested', 1, 'referral_payout_request',
    request_id, p_user_id,
    jsonb_build_object(
      'organizationId', p_organization_id,
      'requestId', request_id,
      'userId', p_user_id,
      'amountMinor', p_amount_minor,
      'currency', program.currency
    ),
    '{}'::jsonb,
    'referral-payout-requested:' || request_id::text
  );
  RETURN request_id;
END
$$;

REVOKE ALL ON FUNCTION commerce.request_referral_payout(uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.request_referral_payout(uuid, uuid, integer, text)
  TO platform_app;

-- The operator sent the money (`paid`) or refused (`rejected`, the reserved amount returns).
CREATE OR REPLACE FUNCTION commerce.resolve_referral_payout(
  p_organization_id uuid,
  p_request_id uuid,
  p_outcome text,
  p_actor_user_id uuid,
  p_note text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  request commerce.referral_payout_requests%ROWTYPE;
BEGIN
  IF p_outcome NOT IN ('paid', 'rejected') THEN
    RAISE EXCEPTION 'unknown payout outcome %', p_outcome USING ERRCODE = '22023';
  END IF;

  SELECT * INTO request
    FROM commerce.referral_payout_requests
   WHERE organization_id = p_organization_id AND id = p_request_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payout request not found' USING ERRCODE = 'P0002';
  END IF;
  IF request.status <> 'requested' THEN
    RETURN request.status;
  END IF;

  UPDATE commerce.referral_payout_requests
     SET status = p_outcome,
         note = p_note,
         resolved_by_user_id = p_actor_user_id,
         resolved_at = now()
   WHERE organization_id = p_organization_id AND id = p_request_id;

  IF p_outcome = 'rejected' THEN
    INSERT INTO commerce.referral_ledger (
      organization_id, referrer_user_id, kind, amount_minor, currency,
      payout_request_id, available_at
    )
    VALUES (
      p_organization_id, request.user_id, 'payout_return', request.amount_minor,
      request.currency, request.id, now()
    );
  END IF;

  INSERT INTO events.outbox (
    organization_id, event_name, event_version, aggregate_type, aggregate_id,
    actor_user_id, payload, metadata, idempotency_key
  )
  VALUES (
    p_organization_id, 'referral.payout_' || p_outcome, 1, 'referral_payout_request',
    request.id, p_actor_user_id,
    jsonb_build_object(
      'organizationId', p_organization_id,
      'requestId', request.id,
      'userId', request.user_id,
      'amountMinor', request.amount_minor,
      'currency', request.currency
    ),
    '{}'::jsonb,
    'referral-payout-resolved:' || request.id::text
  );
  RETURN p_outcome;
END
$$;

REVOKE ALL ON FUNCTION commerce.resolve_referral_payout(uuid, uuid, text, uuid, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.resolve_referral_payout(uuid, uuid, text, uuid, text)
  TO platform_app;
