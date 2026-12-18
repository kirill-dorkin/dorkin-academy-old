# ADR-0088: Referral program

- Status: Proposed (waiting for the owner: commission rules and the payout method, see Open decisions)
- Date: 2026-12-18
- Extends: ADR-0087 (subscription access), ADR-0044 (immutable money terms)
- Related: ADR-0071 (no worker host: everything settles inline), ADR-0086 (funnel events)

## Context

The owner sells subscription access to the home catalog (ADR-0087, about 2000 сом a month) and wants learners to bring others: an inviter earns 500 сом for the payments of the people they invited, and can withdraw the money. Nothing like it exists. What already exists and is reused:

- every provider payment of a subscription is a row in `commerce.subscription_payments`, unique per payment key, so a repeated webhook can never count twice;
- a refund or chargeback sets the subscription to `revoked`;
- no worker runs in production (ADR-0071), so accrual cannot wait for a background job.

## Decision

### 1. It lives in Commerce

The program is part of the Commerce module: commissions are money derived from Commerce payments, and they must commit in the same transaction as the payment. New tables in schema `commerce`:

- `referral_programs`: one row per organization, the terms as data: commission (minor units), currency, how many payments of one invited learner earn a commission (`max_paid_months`), `hold_days`, `min_payout_minor`, `active`. No row, or `active = false`, means the program is off. A commission pins its amount when it is earned, so changing the terms never rewrites the past.
- `referral_codes`: one code per learner, eight lowercase hex characters, created on first use.
- `referrals`: who invited whom. **First touch wins and never changes**, nobody can invite themselves, and a learner who already paid cannot be attributed afterwards.
- `referral_ledger`: **append-only**. Entries are `commission` (+), `reversal` (−), `payout` (−) and `payout_return` (+). A balance is a sum; nothing is updated or deleted.
- `referral_payout_requests`: a learner's withdrawal request with the details they typed, `requested → paid | rejected`, at most one open request per learner.

### 2. Accrual is a database trigger on the payment

`AFTER INSERT` on `commerce.subscription_payments` adds one `commission` entry when the payer has a referral, the program is active and the invited learner has earned fewer than `max_paid_months` commissions. A unique index on the payment makes it idempotent. The same transaction writes the outbox event `referral.commission_accrued`. Nothing in the subscription code changes.

### 3. Hold, then available

A commission is available for withdrawal `hold_days` after the payment (default 14), so a refund can still cancel it. When a subscription becomes `revoked`, a trigger adds a `reversal` for every commission earned from its payments. A reversal copies the `available_at` of the commission it cancels, so the pair nets to zero both while held and after. If the money was already withdrawn, the available balance can go negative and is netted against later commissions.

### 4. Withdrawal is requested in the app and paid by hand

- `request_referral_payout` reserves the amount at once (a `payout` entry), so it cannot be requested twice. It refuses an amount below `min_payout_minor` or above the available balance.
- The operator (`commerce.manage`) sees the queue with the learner's details and marks a request `paid` after sending the money, or `rejected`, which returns the reserved amount (`payout_return`).
- The platform never holds or moves money. Automatic payouts need a provider with a payout API, identity checks and tax handling, and are out of scope.

### 5. Attribution and the learner's cabinet

- `GET /v1/me/referral/{org}`: the code, the program terms, invited and paying counts, earned, pending, available and withdrawn amounts, and the last payouts.
- `POST /v1/me/referral/{org}/attach { code }`: remembers who invited the caller. The answer is one of `attached`, `already_attached`, `invalid_code`, `self_referral`, `already_paying`, `program_off`.
- `POST /v1/me/referral/{org}/payouts { amountMinor, details }`.
- Operator: `GET|PUT /v1/organizations/{id}/referral/program`, `GET …/referral/payouts?status=`, `POST …/referral/payouts/{id}/resolve { outcome, note }`.
- A learner needs no membership to have a code or to be attributed: the organization is resolved from its public slug (as in the public catalog reads).

### 6. Money is written only by SQL functions and triggers

The application role gets `SELECT` on the referral tables, plus `INSERT`/`UPDATE` of the program terms. Codes, attribution, the ledger and payout requests change only through `SECURITY DEFINER` functions and triggers, as in ADR-0087.

## Open decisions (owner)

1. **Which payments earn.** Proposed default: every payment for the first 12 months of the invited learner (`max_paid_months = 12`). The owner may prefer only the first payment (`1`). It is data, not code.
2. **Commission currency.** KGS (500 сом = 50 000 тыйын). Subscription prices are charged in the provider's currencies, so the commission is a fixed amount independent of the exchange rate.
3. **Payout details.** The learner types their name and a phone number or card into a free text field; it is shown to the operator only. Storing it needs a line in the privacy policy. Prefer a phone number of a wallet over a full card number.
4. **Taxes and the legal status of referral payments** are the owner's and their accountant's responsibility; this ADR is not legal advice.

## Consequences

- Migration `000058_referral_program.sql` is additive. It adds one unique constraint to `commerce.subscription_payments` (`organization_id, id`).
- A learner can attribute many accounts to themselves with other accounts; the defences are first touch, the hold, no attribution after the first payment, and manual payout review. Rate limiting of attribution can be added to ADR-0070 if abuse appears.
- No automatic payouts, no multi-level referral, no discount for the invited learner.

## Alternatives considered

- **Accrual in the application after the webhook.** Rejected: a crash between the payment and the commission would lose money, and a retry could double it.
- **Updating a balance column.** Rejected: an append-only ledger can be audited and a balance is always derivable.
- **A third-party affiliate service.** Rejected for now: it takes a commission, needs integration with lava.top, and the owner pays by hand at the start anyway.
