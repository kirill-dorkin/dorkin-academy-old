import { Injectable } from "@nestjs/common";
import type {
  AttachReferralResult,
  OperatorReferralPayout,
  OwnReferral,
  PutReferralProgramRequest,
  ReferralPayout,
  ReferralProgram
} from "@platform/contracts";
import type { DatabaseTransaction } from "@platform/database";

import {
  PayoutAmountError,
  ReferralRepository
} from "../application/referral.repository";

type ProgramRow = {
  active: boolean;
  commission_minor: number;
  currency: string;
  max_paid_months: number;
  hold_days: number;
  min_payout_minor: number;
};

type PayoutRow = {
  id: string;
  user_id: string;
  details: string;
  amount_minor: number;
  currency: string;
  status: ReferralPayout["status"];
  note: string | null;
  created_at: Date;
  resolved_at: Date | null;
};

const PAYOUT_COLUMNS =
  "id::text, user_id::text, details, amount_minor, currency, status, note, created_at, resolved_at";

const program = (row: ProgramRow): ReferralProgram => ({
  active: row.active,
  commissionMinor: row.commission_minor,
  currency: row.currency,
  maxPaidMonths: row.max_paid_months,
  holdDays: row.hold_days,
  minPayoutMinor: row.min_payout_minor
});

const payout = (row: PayoutRow): ReferralPayout => ({
  id: row.id,
  amountMinor: row.amount_minor,
  currency: row.currency,
  status: row.status,
  note: row.note,
  createdAt: row.created_at.toISOString(),
  resolvedAt: row.resolved_at?.toISOString() ?? null
});

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error("PostgreSQL returned no row.");
  return row;
}

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;

@Injectable()
export class PostgresReferralRepository extends ReferralRepository {
  async organizationIdBySlug(
    transaction: DatabaseTransaction,
    organizationSlug: string
  ): Promise<string | null> {
    const result = await transaction.client.query<{ id: string | null }>(
      "SELECT commerce.referral_organization_id($1)::text AS id",
      [organizationSlug]
    );
    return result.rows[0]?.id ?? null;
  }

  async ensureCode(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<string> {
    const result = await transaction.client.query<{ code: string }>(
      "SELECT commerce.ensure_referral_code($1, $2) AS code",
      [organizationId, userId]
    );
    return first(result.rows).code;
  }

  async attach(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string,
    code: string
  ): Promise<AttachReferralResult["result"]> {
    const result = await transaction.client.query<{
      result: AttachReferralResult["result"];
    }>("SELECT commerce.attach_referral($1, $2, $3) AS result", [
      organizationId,
      userId,
      code
    ]);
    return first(result.rows).result;
  }

  async findProgram(
    transaction: DatabaseTransaction,
    organizationId: string
  ): Promise<ReferralProgram | null> {
    const result = await transaction.client.query<ProgramRow>(
      `SELECT active, commission_minor, currency, max_paid_months, hold_days, min_payout_minor
         FROM commerce.referral_programs
        WHERE organization_id = $1`,
      [organizationId]
    );
    const row = result.rows[0];
    return row === undefined ? null : program(row);
  }

  async putProgram(
    transaction: DatabaseTransaction,
    organizationId: string,
    input: PutReferralProgramRequest
  ): Promise<ReferralProgram> {
    const result = await transaction.client.query<ProgramRow>(
      `INSERT INTO commerce.referral_programs
         (organization_id, active, commission_minor, currency, max_paid_months,
          hold_days, min_payout_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (organization_id) DO UPDATE SET
         active = EXCLUDED.active,
         commission_minor = EXCLUDED.commission_minor,
         currency = EXCLUDED.currency,
         max_paid_months = EXCLUDED.max_paid_months,
         hold_days = EXCLUDED.hold_days,
         min_payout_minor = EXCLUDED.min_payout_minor,
         updated_at = now()
       RETURNING active, commission_minor, currency, max_paid_months, hold_days, min_payout_minor`,
      [
        organizationId,
        input.active,
        input.commissionMinor,
        input.currency,
        input.maxPaidMonths,
        input.holdDays,
        input.minPayoutMinor
      ]
    );
    return program(first(result.rows));
  }

  async stats(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<OwnReferral["stats"]> {
    const money = await transaction.client.query<{
      earned: number;
      pending: number;
      available: number;
      withdrawn: number;
      paying: number;
    }>(
      `SELECT COALESCE(sum(amount_minor) FILTER (WHERE kind IN ('commission', 'reversal')), 0)::integer AS earned,
              COALESCE(sum(amount_minor) FILTER (WHERE available_at > now()), 0)::integer AS pending,
              COALESCE(sum(amount_minor) FILTER (WHERE available_at <= now()), 0)::integer AS available,
              COALESCE(-sum(amount_minor) FILTER (WHERE kind IN ('payout', 'payout_return')), 0)::integer AS withdrawn,
              count(DISTINCT referral_id) FILTER (WHERE kind = 'commission')::integer AS paying
         FROM commerce.referral_ledger
        WHERE organization_id = $1 AND referrer_user_id = $2`,
      [organizationId, userId]
    );
    const invited = await transaction.client.query<{ invited: number }>(
      `SELECT count(*)::integer AS invited
         FROM commerce.referrals
        WHERE organization_id = $1 AND referrer_user_id = $2`,
      [organizationId, userId]
    );
    const row = first(money.rows);
    return {
      invited: first(invited.rows).invited,
      paying: row.paying,
      earnedMinor: row.earned,
      pendingMinor: row.pending,
      availableMinor: row.available,
      withdrawnMinor: row.withdrawn
    };
  }

  async ownPayouts(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<ReferralPayout[]> {
    const result = await transaction.client.query<PayoutRow>(
      `SELECT ${PAYOUT_COLUMNS}
         FROM commerce.referral_payout_requests
        WHERE organization_id = $1 AND user_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 20`,
      [organizationId, userId]
    );
    return result.rows.map(payout);
  }

  async requestPayout(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string,
    amountMinor: number,
    details: string
  ): Promise<ReferralPayout> {
    // A business error aborts the transaction; the caller turns it into an HTTP error at once.
    let requestId: string;
    try {
      const result = await transaction.client.query<{ id: string }>(
        "SELECT commerce.request_referral_payout($1, $2, $3, $4)::text AS id",
        [organizationId, userId, amountMinor, details]
      );
      requestId = first(result.rows).id;
    } catch (error) {
      if (
        errorCode(error) === "23514" &&
        error instanceof Error &&
        error.message.includes("below the minimum")
      )
        throw new PayoutAmountError("below_minimum");
      if (errorCode(error) === "23514")
        throw new PayoutAmountError("insufficient");
      throw error;
    }
    const result = await transaction.client.query<PayoutRow>(
      `SELECT ${PAYOUT_COLUMNS}
         FROM commerce.referral_payout_requests
        WHERE organization_id = $1 AND id = $2`,
      [organizationId, requestId]
    );
    return payout(first(result.rows));
  }

  async operatorPayouts(
    transaction: DatabaseTransaction,
    organizationId: string,
    status: ReferralPayout["status"]
  ): Promise<OperatorReferralPayout[]> {
    const result = await transaction.client.query<PayoutRow>(
      `SELECT ${PAYOUT_COLUMNS}
         FROM commerce.referral_payout_requests
        WHERE organization_id = $1 AND status = $2
        ORDER BY created_at, id
        LIMIT 200`,
      [organizationId, status]
    );
    return result.rows.map((row) => ({
      ...payout(row),
      userId: row.user_id,
      details: row.details
    }));
  }

  async resolvePayout(
    transaction: DatabaseTransaction,
    input: Parameters<ReferralRepository["resolvePayout"]>[1]
  ): Promise<ReferralPayout["status"] | null> {
    try {
      const result = await transaction.client.query<{
        status: ReferralPayout["status"];
      }>(
        "SELECT commerce.resolve_referral_payout($1, $2, $3, $4, $5) AS status",
        [
          input.organizationId,
          input.requestId,
          input.outcome,
          input.actorUserId,
          input.note
        ]
      );
      return first(result.rows).status;
    } catch (error) {
      if (errorCode(error) === "P0002") return null;
      throw error;
    }
  }
}
