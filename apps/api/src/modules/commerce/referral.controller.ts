import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query
} from "@nestjs/common";
import {
  attachReferralRequestSchema,
  organizationSlugSchema,
  putReferralProgramRequestSchema,
  referralPayoutStatusSchema,
  requestReferralPayoutRequestSchema,
  resolveReferralPayoutRequestSchema,
  uuidSchema,
  type AttachReferralResult,
  type OperatorReferralPayouts,
  type OwnReferral,
  type ReferralPayout,
  type ReferralProgram
} from "@platform/contracts";

import { parseRequest } from "../../http/validation";
import { ReferralApplicationService } from "./application/referral.service";

/** ADR-0088: the learner's own referral cabinet. */
@Controller("me/referral/:organizationSlug")
export class OwnReferralController {
  constructor(private readonly referrals: ReferralApplicationService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  get(@Param("organizationSlug") slug: string): Promise<OwnReferral> {
    return this.referrals.own(parseRequest(organizationSlugSchema, slug));
  }

  @Post("attach")
  @HttpCode(HttpStatus.OK)
  attach(
    @Param("organizationSlug") slug: string,
    @Body() body: unknown
  ): Promise<AttachReferralResult> {
    return this.referrals.attach(
      parseRequest(organizationSlugSchema, slug),
      parseRequest(attachReferralRequestSchema, body)
    );
  }

  @Post("payouts")
  @HttpCode(HttpStatus.CREATED)
  requestPayout(
    @Param("organizationSlug") slug: string,
    @Body() body: unknown
  ): Promise<ReferralPayout> {
    return this.referrals.requestPayout(
      parseRequest(organizationSlugSchema, slug),
      parseRequest(requestReferralPayoutRequestSchema, body)
    );
  }
}

/** ADR-0088: the operator's program terms and payout queue (`commerce.manage`). */
@Controller("organizations/:organizationId/referral")
export class ReferralOperatorController {
  constructor(private readonly referrals: ReferralApplicationService) {}

  @Get("program")
  @Header("Cache-Control", "no-store")
  getProgram(
    @Param("organizationId") organizationId: string
  ): Promise<{ program: ReferralProgram | null }> {
    return this.referrals.getProgram(parseRequest(uuidSchema, organizationId));
  }

  @Put("program")
  putProgram(
    @Param("organizationId") organizationId: string,
    @Body() body: unknown
  ): Promise<ReferralProgram> {
    return this.referrals.putProgram(
      parseRequest(uuidSchema, organizationId),
      parseRequest(putReferralProgramRequestSchema, body)
    );
  }

  @Get("payouts")
  @Header("Cache-Control", "no-store")
  payouts(
    @Param("organizationId") organizationId: string,
    @Query("status") status: string | undefined
  ): Promise<OperatorReferralPayouts> {
    return this.referrals.payoutsToPay(
      parseRequest(uuidSchema, organizationId),
      parseRequest(referralPayoutStatusSchema, status ?? "requested")
    );
  }

  @Post("payouts/:requestId/resolve")
  @HttpCode(HttpStatus.OK)
  resolve(
    @Param("organizationId") organizationId: string,
    @Param("requestId") requestId: string,
    @Body() body: unknown
  ): Promise<{ status: ReferralPayout["status"] }> {
    return this.referrals.resolvePayout(
      parseRequest(uuidSchema, organizationId),
      parseRequest(uuidSchema, requestId),
      parseRequest(resolveReferralPayoutRequestSchema, body)
    );
  }
}
