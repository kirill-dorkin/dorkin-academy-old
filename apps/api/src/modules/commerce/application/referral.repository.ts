import type {
  AttachReferralResult,
  OperatorReferralPayout,
  OwnReferral,
  PutReferralProgramRequest,
  ReferralPayout,
  ReferralProgram
} from "@platform/contracts";
import type { DatabaseTransaction } from "@platform/database";

/** The requested payout is below the minimum or above the available balance. */
export class PayoutAmountError extends Error {
  constructor(readonly reason: "below_minimum" | "insufficient") {
    super(`Referral payout rejected: ${reason}.`);
  }
}

/** ADR-0088: referral codes, attribution, the commission ledger and payout requests. */
export abstract class ReferralRepository {
  /** The active organization for a public slug, also for a learner who is not a member yet. */
  abstract organizationIdBySlug(
    transaction: DatabaseTransaction,
    organizationSlug: string
  ): Promise<string | null>;

  abstract ensureCode(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<string>;

  abstract attach(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string,
    code: string
  ): Promise<AttachReferralResult["result"]>;

  abstract findProgram(
    transaction: DatabaseTransaction,
    organizationId: string
  ): Promise<ReferralProgram | null>;

  abstract putProgram(
    transaction: DatabaseTransaction,
    organizationId: string,
    program: PutReferralProgramRequest
  ): Promise<ReferralProgram>;

  abstract stats(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<OwnReferral["stats"]>;

  abstract ownPayouts(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string
  ): Promise<ReferralPayout[]>;

  /** Throws PayoutAmountError for a bad amount; a unique violation means a request is open. */
  abstract requestPayout(
    transaction: DatabaseTransaction,
    organizationId: string,
    userId: string,
    amountMinor: number,
    details: string
  ): Promise<ReferralPayout>;

  abstract operatorPayouts(
    transaction: DatabaseTransaction,
    organizationId: string,
    status: ReferralPayout["status"]
  ): Promise<OperatorReferralPayout[]>;

  /** Returns the resulting status; `null` when the request does not exist. */
  abstract resolvePayout(
    transaction: DatabaseTransaction,
    input: Readonly<{
      organizationId: string;
      requestId: string;
      outcome: "paid" | "rejected";
      actorUserId: string;
      note: string | null;
    }>
  ): Promise<ReferralPayout["status"] | null>;
}
