import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import {
  ownReferralSchema,
  type AttachReferralRequest,
  type AttachReferralResult,
  type OperatorReferralPayouts,
  type OwnReferral,
  type PutReferralProgramRequest,
  type ReferralPayout,
  type ReferralProgram,
  type RequestReferralPayoutRequest,
  type ResolveReferralPayoutRequest
} from "@platform/contracts";
import type { DatabaseTransaction } from "@platform/database";

import { DatabaseService } from "../../../database/database.service";
import { OutboxRepository } from "../../../outbox/outbox.repository";
import { RequestContextService } from "../../../request-context/request-context.service";
import { AuthorizationApplicationService } from "../../authorization/application/authorization.service";
import { IdentityApplicationService } from "../../identity/application/identity.service";
import { PayoutAmountError, ReferralRepository } from "./referral.repository";

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "23505";

/** ADR-0088: the learner's referral cabinet and the operator's program and payouts. */
@Injectable()
export class ReferralApplicationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly requestContext: RequestContextService,
    private readonly referrals: ReferralRepository,
    private readonly identity: IdentityApplicationService,
    private readonly authorization: AuthorizationApplicationService,
    private readonly outbox: OutboxRepository
  ) {}

  /** `GET /v1/me/referral/{org}`: the code, the program terms, the balance and the payouts. */
  own(organizationSlug: string): Promise<OwnReferral> {
    return this.asLearner(
      organizationSlug,
      async (transaction, organizationId, userId) => {
        const code = await this.referrals.ensureCode(
          transaction,
          organizationId,
          userId
        );
        const program = await this.referrals.findProgram(
          transaction,
          organizationId
        );
        const stats = await this.referrals.stats(
          transaction,
          organizationId,
          userId
        );
        const payouts = await this.referrals.ownPayouts(
          transaction,
          organizationId,
          userId
        );
        return ownReferralSchema.parse({
          code,
          program: program?.active === true ? program : null,
          stats,
          payouts
        });
      }
    );
  }

  /** `POST /v1/me/referral/{org}/attach`: remember who invited the caller (first touch wins). */
  attach(
    organizationSlug: string,
    command: AttachReferralRequest
  ): Promise<AttachReferralResult> {
    return this.asLearner(
      organizationSlug,
      async (transaction, organizationId, userId) => ({
        result: await this.referrals.attach(
          transaction,
          organizationId,
          userId,
          command.code
        )
      })
    );
  }

  /** `POST /v1/me/referral/{org}/payouts`: reserve money for withdrawal. */
  requestPayout(
    organizationSlug: string,
    command: RequestReferralPayoutRequest
  ): Promise<ReferralPayout> {
    return this.asLearner(
      organizationSlug,
      async (transaction, organizationId, userId) => {
        try {
          return await this.referrals.requestPayout(
            transaction,
            organizationId,
            userId,
            command.amountMinor,
            command.details
          );
        } catch (error) {
          if (error instanceof PayoutAmountError)
            throw new BadRequestException(
              error.reason === "below_minimum"
                ? "The amount is below the minimum payout."
                : "The amount is more than the available balance."
            );
          if (isUniqueViolation(error))
            throw new ConflictException(
              "A payout request is already waiting to be paid."
            );
          throw error;
        }
      }
    );
  }

  getProgram(
    organizationId: string
  ): Promise<{ program: ReferralProgram | null }> {
    return this.manage(organizationId, async (transaction) => ({
      program: await this.referrals.findProgram(transaction, organizationId)
    }));
  }

  putProgram(
    organizationId: string,
    command: PutReferralProgramRequest
  ): Promise<ReferralProgram> {
    return this.manage(organizationId, async (transaction, userId) => {
      const program = await this.referrals.putProgram(
        transaction,
        organizationId,
        command
      );
      await this.outbox.append(transaction, {
        organizationId,
        eventName: "referral_program.updated",
        eventVersion: 1,
        aggregateType: "referral_program",
        aggregateId: organizationId,
        actorUserId: userId,
        payload: { organizationId, ...program }
      });
      return program;
    });
  }

  payoutsToPay(
    organizationId: string,
    status: ReferralPayout["status"]
  ): Promise<OperatorReferralPayouts> {
    return this.manage(organizationId, async (transaction) => ({
      payouts: await this.referrals.operatorPayouts(
        transaction,
        organizationId,
        status
      )
    }));
  }

  resolvePayout(
    organizationId: string,
    requestId: string,
    command: ResolveReferralPayoutRequest
  ): Promise<{ status: ReferralPayout["status"] }> {
    return this.manage(organizationId, async (transaction, userId) => {
      const status = await this.referrals.resolvePayout(transaction, {
        organizationId,
        requestId,
        outcome: command.outcome,
        actorUserId: userId,
        note: command.note ?? null
      });
      if (status === null)
        throw new NotFoundException("Payout request not found.");
      return { status };
    });
  }

  private asLearner<T>(
    organizationSlug: string,
    operation: (
      transaction: DatabaseTransaction,
      organizationId: string,
      userId: string
    ) => Promise<T>
  ): Promise<T> {
    const { userId } = this.requestContext.requirePrincipal();
    return this.database.userTransaction({ userId }, async (transaction) => {
      await this.identity.requireActiveUser(transaction, userId);
      const organizationId = await this.referrals.organizationIdBySlug(
        transaction,
        organizationSlug
      );
      if (organizationId === null)
        throw new NotFoundException("Organization not found.");
      await transaction.client.query(
        "SELECT set_config('app.organization_id',$1,true)",
        [organizationId]
      );
      return operation(transaction, organizationId, userId);
    });
  }

  private manage<T>(
    organizationId: string,
    operation: (transaction: DatabaseTransaction, userId: string) => Promise<T>
  ): Promise<T> {
    const context = this.requestContext.tenantContext(organizationId);
    return this.database.tenantTransaction(context, async (transaction) => {
      await this.identity.requireActiveUser(transaction, context.userId);
      await this.authorization.requireCapability(
        transaction,
        context.userId,
        "commerce.manage",
        { organizationId, type: "organization", id: organizationId }
      );
      return operation(transaction, context.userId);
    });
  }
}
