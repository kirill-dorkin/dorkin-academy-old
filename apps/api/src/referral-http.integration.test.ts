import { randomUUID } from "node:crypto";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  attachReferralResultSchema,
  operatorReferralPayoutsSchema,
  ownReferralSchema,
  referralPayoutSchema,
  subscriptionPlanPriceSchema,
  subscriptionPlanSchema
} from "@platform/contracts";
import { createDatabasePool } from "@platform/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestOrganization } from "./test-support/create-test-organization";
import { createApiApplication } from "./app.factory";
import {
  attachPlatformPrincipal,
  type PlatformPrincipalCarrier
} from "./request-context/platform-principal";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim().length === 0)
    throw new Error(`${name} is required for referral integration tests.`);
  return value;
}

/** ADR-0088: referral codes, attribution, commissions, the hold, payouts and reversals. */
describe("referral program HTTP and SQL lifecycle", () => {
  const migrationPool = createDatabasePool(
    requireEnv("DATABASE_MIGRATION_URL"),
    { applicationName: "referral-integration-fixtures" }
  );
  const appPool = createDatabasePool(requireEnv("DATABASE_URL"), {
    applicationName: "referral-integration-app"
  });

  let app: NestFastifyApplication;
  let ownerId = "";
  let referrerId = "";
  let referredId = "";
  let secondReferrerId = "";
  let secondReferredId = "";
  let organizationId = "";
  let organizationSlug = "";
  let priceId = "";
  let referrerCode = "";
  let payoutId = "";

  async function createUser(label: string): Promise<string> {
    const result = await migrationPool.query<{ id: string }>(
      `INSERT INTO identity.users (email, display_name) VALUES ($1, $2) RETURNING id::text`,
      [`${label}-${randomUUID()}@example.test`, label]
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Failed to create test identity.");
    return id;
  }

  const as = (userId: string) => ({ "x-test-user-id": userId });

  async function cabinet(userId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/v1/me/referral/${organizationSlug}`,
      headers: as(userId)
    });
    expect(response.statusCode).toBe(200);
    return ownReferralSchema.parse(JSON.parse(response.body));
  }

  async function attach(userId: string, code: string) {
    const response = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/attach`,
      headers: as(userId),
      payload: { code }
    });
    expect(response.statusCode).toBe(200);
    return attachReferralResultSchema.parse(JSON.parse(response.body)).result;
  }

  /** A paying subscriber: member, subscription and one provider payment (the SQL boundary). */
  async function subscribe(userId: string): Promise<string> {
    await migrationPool.query(
      `INSERT INTO organizations.memberships (organization_id, user_id, status, joined_at)
       VALUES ($1, $2, 'active', now()) ON CONFLICT DO NOTHING`,
      [organizationId, userId]
    );
    const result = await migrationPool.query<{ id: string }>(
      `INSERT INTO commerce.subscriptions
         (organization_id, user_id, plan_price_id, amount_minor, currency, billing_period, idempotency_key)
       VALUES ($1, $2, $3, 99000, 'RUB', 'month', $4)
       RETURNING id::text`,
      [organizationId, userId, priceId, `key-${randomUUID()}`]
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Failed to create subscription.");
    return id;
  }

  async function applyEvent(
    subscriptionId: string,
    kind: "payment_succeeded" | "revoked",
    paymentKey: string | null
  ) {
    await appPool.query(
      `SELECT commerce.apply_subscription_event($1, $2, $3, $4, $5, $6, now())`,
      [
        organizationId,
        subscriptionId,
        kind,
        paymentKey,
        paymentKey === null ? null : 99000,
        paymentKey === null ? null : "RUB"
      ]
    );
  }

  beforeAll(async () => {
    ownerId = await createUser("referral-owner");
    referrerId = await createUser("referral-referrer");
    referredId = await createUser("referral-referred");
    secondReferrerId = await createUser("referral-referrer-two");
    secondReferredId = await createUser("referral-referred-two");

    app = await createApiApplication();
    app
      .getHttpAdapter()
      .getInstance()
      .addHook("onRequest", async (request) => {
        const testUserId = request.headers["x-test-user-id"];
        if (typeof testUserId === "string" && testUserId.length > 0)
          attachPlatformPrincipal(request as PlatformPrincipalCarrier, {
            userId: testUserId
          });
      });
    await app.init();

    organizationSlug = `referrals-${randomUUID().slice(0, 8)}`;
    organizationId = (
      await createTestOrganization(migrationPool, ownerId, {
        slug: organizationSlug,
        name: "Referral integration"
      })
    ).id;

    const plan = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/subscription-plans`,
      headers: as(ownerId),
      payload: { slug: "full", name: "Полный доступ" }
    });
    const planId = subscriptionPlanSchema.parse(JSON.parse(plan.body)).id;
    const price = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/subscription-plans/${planId}/prices`,
      headers: as(ownerId),
      payload: { amountMinor: 99000, currency: "RUB", billingPeriod: "month" }
    });
    priceId = subscriptionPlanPriceSchema.parse(JSON.parse(price.body)).id;
  });

  afterAll(async () => {
    await app.close();
    await appPool.end();
    await migrationPool.end();
  });

  it("issues a stable code and says the program is off until the operator sets it", async () => {
    const first = await cabinet(referrerId);
    expect(first.program).toBeNull();
    expect(first.code).toMatch(/^[0-9a-f]{8}$/);
    referrerCode = first.code;
    expect((await cabinet(referrerId)).code).toBe(referrerCode);

    expect(await attach(referredId, referrerCode)).toBe("program_off");
  });

  it("lets only commerce managers set the program", async () => {
    const terms = {
      active: true,
      commissionMinor: 50000,
      currency: "KGS",
      maxPaidMonths: 2,
      holdDays: 14,
      minPayoutMinor: 30000
    };
    const denied = await app.inject({
      method: "PUT",
      url: `/v1/organizations/${organizationId}/referral/program`,
      headers: as(referrerId),
      payload: terms
    });
    expect(denied.statusCode).toBe(403);

    const saved = await app.inject({
      method: "PUT",
      url: `/v1/organizations/${organizationId}/referral/program`,
      headers: as(ownerId),
      payload: terms
    });
    expect(saved.statusCode).toBe(200);
    expect((await cabinet(referrerId)).program?.commissionMinor).toBe(50000);
  });

  it("attributes the first touch only, never to yourself or to a bad code", async () => {
    expect(await attach(referredId, "00000000")).toBe("invalid_code");
    expect(await attach(referrerId, referrerCode)).toBe("self_referral");
    expect(await attach(referredId, referrerCode)).toBe("attached");
    expect(await attach(referredId, referrerCode)).toBe("already_attached");

    const other = (await cabinet(secondReferrerId)).code;
    expect(await attach(referredId, other)).toBe("already_attached");
    expect((await cabinet(referrerId)).stats.invited).toBe(1);
  });

  it("earns one held commission per payment, once, up to the limit", async () => {
    const subscriptionId = await subscribe(referredId);
    await applyEvent(
      subscriptionId,
      "payment_succeeded",
      `pay-${randomUUID()}`
    );

    const duplicateKey = `pay-${randomUUID()}`;
    await applyEvent(subscriptionId, "payment_succeeded", duplicateKey);
    await applyEvent(subscriptionId, "payment_succeeded", duplicateKey);
    // A third payment is over the limit of two commissions.
    await applyEvent(
      subscriptionId,
      "payment_succeeded",
      `pay-${randomUUID()}`
    );

    const stats = (await cabinet(referrerId)).stats;
    expect(stats.paying).toBe(1);
    expect(stats.earnedMinor).toBe(100000);
    expect(stats.pendingMinor).toBe(100000);
    expect(stats.availableMinor).toBe(0);
  });

  it("refuses a payout before the hold passes, then reserves the money after it", async () => {
    const early = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/payouts`,
      headers: as(referrerId),
      payload: { amountMinor: 50000, details: "Айбек, +996 700 000 000" }
    });
    expect(early.statusCode).toBe(400);

    // The 14-day hold is shortened by the fixture role, which owns the ledger.
    await migrationPool.query(
      `UPDATE commerce.referral_ledger SET available_at = now() - interval '1 day'
        WHERE organization_id = $1 AND referrer_user_id = $2`,
      [organizationId, referrerId]
    );
    expect((await cabinet(referrerId)).stats.availableMinor).toBe(100000);

    const small = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/payouts`,
      headers: as(referrerId),
      payload: { amountMinor: 10000, details: "Айбек, +996 700 000 000" }
    });
    expect(small.statusCode).toBe(400);

    const created = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/payouts`,
      headers: as(referrerId),
      payload: { amountMinor: 60000, details: "Айбек, +996 700 000 000" }
    });
    expect(created.statusCode).toBe(201);
    const payout = referralPayoutSchema.parse(JSON.parse(created.body));
    expect(payout.status).toBe("requested");
    payoutId = payout.id;

    const after = (await cabinet(referrerId)).stats;
    expect(after.availableMinor).toBe(40000);
    expect(after.withdrawnMinor).toBe(60000);

    const second = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/payouts`,
      headers: as(referrerId),
      payload: { amountMinor: 30000, details: "Айбек, +996 700 000 000" }
    });
    expect(second.statusCode).toBe(409);
  });

  it("shows payout details to the operator only, and a rejection returns the money", async () => {
    const hidden = await app.inject({
      method: "GET",
      url: `/v1/organizations/${organizationId}/referral/payouts`,
      headers: as(referrerId)
    });
    expect(hidden.statusCode).toBe(403);

    const queue = await app.inject({
      method: "GET",
      url: `/v1/organizations/${organizationId}/referral/payouts`,
      headers: as(ownerId)
    });
    expect(queue.statusCode).toBe(200);
    const waiting = operatorReferralPayoutsSchema.parse(
      JSON.parse(queue.body)
    ).payouts;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.details).toContain("+996");
    expect(waiting[0]?.userId).toBe(referrerId);

    const rejected = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/referral/payouts/${payoutId}/resolve`,
      headers: as(ownerId),
      payload: { outcome: "rejected", note: "Проверьте номер" }
    });
    expect(rejected.statusCode).toBe(200);
    expect((await cabinet(referrerId)).stats.availableMinor).toBe(100000);

    // A resolved request cannot be resolved again, and no money moves twice.
    const again = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/referral/payouts/${payoutId}/resolve`,
      headers: as(ownerId),
      payload: { outcome: "paid" }
    });
    expect(again.statusCode).toBe(200);
    expect(JSON.parse(again.body)).toEqual({ status: "rejected" });
    expect((await cabinet(referrerId)).stats.availableMinor).toBe(100000);
  });

  it("marks a payout paid and keeps the money out of the balance", async () => {
    const created = await app.inject({
      method: "POST",
      url: `/v1/me/referral/${organizationSlug}/payouts`,
      headers: as(referrerId),
      payload: { amountMinor: 100000, details: "Айбек, Visa **** 0000" }
    });
    expect(created.statusCode).toBe(201);
    const id = referralPayoutSchema.parse(JSON.parse(created.body)).id;

    const paid = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/referral/payouts/${id}/resolve`,
      headers: as(ownerId),
      payload: { outcome: "paid" }
    });
    expect(paid.statusCode).toBe(200);

    const stats = (await cabinet(referrerId)).stats;
    expect(stats.availableMinor).toBe(0);
    expect(stats.withdrawnMinor).toBe(100000);
  });

  it("cancels the commission of a refunded subscription and keeps the ledger append-only", async () => {
    const code = (await cabinet(secondReferrerId)).code;
    expect(await attach(secondReferredId, code)).toBe("attached");
    const subscriptionId = await subscribe(secondReferredId);
    await applyEvent(
      subscriptionId,
      "payment_succeeded",
      `pay-${randomUUID()}`
    );
    expect((await cabinet(secondReferrerId)).stats.pendingMinor).toBe(50000);

    await applyEvent(subscriptionId, "revoked", null);
    const stats = (await cabinet(secondReferrerId)).stats;
    expect(stats.earnedMinor).toBe(0);
    expect(stats.pendingMinor).toBe(0);

    await expect(
      appPool.query("UPDATE commerce.referral_ledger SET amount_minor = 1")
    ).rejects.toThrow(/permission denied/);
    await expect(
      appPool.query("DELETE FROM commerce.referral_ledger")
    ).rejects.toThrow(/permission denied/);
  });

  it("does not attribute a learner who already paid", async () => {
    const payerId = await createUser("referral-payer");
    const subscriptionId = await subscribe(payerId);
    await applyEvent(
      subscriptionId,
      "payment_succeeded",
      `pay-${randomUUID()}`
    );
    expect(await attach(payerId, referrerCode)).toBe("already_paying");
  });
});
