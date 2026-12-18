import { z } from "zod";

import { uuidSchema } from "./common";

/** ADR-0088: referral program. Amounts are minor units (тыйын) of the program's currency. */
const currencySchema = z.string().regex(/^[A-Z]{3}$/);

export const referralCodeSchema = z.string().regex(/^[0-9a-f]{8}$/);

export const referralProgramSchema = z.object({
  active: z.boolean(),
  commissionMinor: z.number().int().positive(),
  currency: currencySchema,
  maxPaidMonths: z.number().int().min(1).max(120),
  holdDays: z.number().int().min(0).max(90),
  minPayoutMinor: z.number().int().positive()
});

export const putReferralProgramRequestSchema = z
  .object({
    active: z.boolean(),
    commissionMinor: z.number().int().positive().max(100_000_000),
    currency: currencySchema,
    maxPaidMonths: z.number().int().min(1).max(120),
    holdDays: z.number().int().min(0).max(90),
    minPayoutMinor: z.number().int().positive().max(100_000_000)
  })
  .strict();

export const referralPayoutStatusSchema = z.enum([
  "requested",
  "paid",
  "rejected"
]);

export const referralPayoutSchema = z.object({
  id: uuidSchema,
  amountMinor: z.number().int().positive(),
  currency: currencySchema,
  status: referralPayoutStatusSchema,
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable()
});

/** What the learner sees in «Приглашай друзей». `program` is null while the program is off. */
export const ownReferralSchema = z.object({
  code: referralCodeSchema,
  program: referralProgramSchema.nullable(),
  stats: z.object({
    invited: z.number().int().nonnegative(),
    paying: z.number().int().nonnegative(),
    earnedMinor: z.number().int(),
    pendingMinor: z.number().int(),
    availableMinor: z.number().int(),
    withdrawnMinor: z.number().int()
  }),
  payouts: z.array(referralPayoutSchema)
});

export const attachReferralRequestSchema = z
  .object({ code: referralCodeSchema })
  .strict();

export const attachReferralResultSchema = z.object({
  result: z.enum([
    "attached",
    "already_attached",
    "invalid_code",
    "self_referral",
    "already_paying",
    "program_off"
  ])
});

export const requestReferralPayoutRequestSchema = z
  .object({
    amountMinor: z.number().int().positive().max(100_000_000),
    /** Name and phone number or card, as the learner wants to be paid. */
    details: z.string().trim().min(4).max(200)
  })
  .strict();

export const resolveReferralPayoutRequestSchema = z
  .object({
    outcome: z.enum(["paid", "rejected"]),
    note: z.string().trim().min(1).max(300).optional()
  })
  .strict();

export const operatorReferralProgramSchema = z.object({
  program: referralProgramSchema.nullable()
});

export const operatorReferralPayoutSchema = referralPayoutSchema.extend({
  userId: uuidSchema,
  details: z.string()
});

export const operatorReferralPayoutsSchema = z.object({
  payouts: z.array(operatorReferralPayoutSchema)
});

export type OperatorReferralProgram = z.infer<
  typeof operatorReferralProgramSchema
>;
export type ReferralProgram = z.infer<typeof referralProgramSchema>;
export type PutReferralProgramRequest = z.infer<
  typeof putReferralProgramRequestSchema
>;
export type ReferralPayout = z.infer<typeof referralPayoutSchema>;
export type OwnReferral = z.infer<typeof ownReferralSchema>;
export type AttachReferralRequest = z.infer<typeof attachReferralRequestSchema>;
export type AttachReferralResult = z.infer<typeof attachReferralResultSchema>;
export type RequestReferralPayoutRequest = z.infer<
  typeof requestReferralPayoutRequestSchema
>;
export type ResolveReferralPayoutRequest = z.infer<
  typeof resolveReferralPayoutRequestSchema
>;
export type OperatorReferralPayout = z.infer<
  typeof operatorReferralPayoutSchema
>;
export type OperatorReferralPayouts = z.infer<
  typeof operatorReferralPayoutsSchema
>;
