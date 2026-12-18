// Browser versions of the response schemas Web parses on the client, built with
// `zod/mini` so pages ship only the validators they use (spec WP-6). Each one
// must accept and reject exactly what its full schema does:
// client.test.ts compares them on shared fixtures. Servers keep the full schemas.
import * as z from "zod/mini";

const uuid = z.uuid();
const slug = z
  .string()
  .check(
    z.minLength(2),
    z.maxLength(63),
    z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  );
const trimmedTitle = z
  .string()
  .check(z.trim(), z.minLength(1), z.maxLength(200));
const int = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.int().check(z.gte(min), z.lte(max));

export const clientIdentityUserSchema = z.object({
  id: uuid,
  email: z.email().check(z.maxLength(320)),
  displayName: z.nullable(z.string()),
  status: z.enum(["active", "suspended", "deleted"])
});

export const clientOAuthProvidersResponseSchema = z.object({
  providers: z.array(z.enum(["google", "github"]))
});

export const clientQuizCheckResultSchema = z.strictObject({
  attemptNumber: int(1),
  outcome: z.enum(["passed", "failed"]),
  score: z.union([z.literal(0), z.literal(1)]),
  feedback: z.string().check(z.minLength(1), z.maxLength(500))
});

export const clientAssignmentCheckResultSchema = z.strictObject({
  attemptNumber: int(1),
  outcome: z.enum(["passed", "failed"]),
  score: z.number().check(z.gte(0), z.lte(1)),
  checks: z
    .array(
      z.strictObject({
        label: z.string().check(z.minLength(1), z.maxLength(200)),
        passed: z.boolean(),
        hint: z.optional(z.string().check(z.maxLength(600)))
      })
    )
    .check(z.maxLength(100))
});

const presentation = {
  skillId: uuid,
  title: trimmedTitle,
  description: z.nullable(z.string().check(z.maxLength(5000))),
  position: int(0)
};
const skillProgress = z
  .discriminatedUnion("state", [
    z.object({
      ...presentation,
      state: z.literal("unobserved"),
      masteryScore: z.null(),
      evidenceCount: z.literal(0),
      scoredEvidenceCount: z.literal(0),
      lastEvidenceAt: z.null()
    }),
    z.object({
      ...presentation,
      state: z.literal("observed_unscored"),
      masteryScore: z.null(),
      evidenceCount: int(1),
      scoredEvidenceCount: z.literal(0),
      lastEvidenceAt: z.iso.datetime()
    }),
    z.object({
      ...presentation,
      state: z.literal("assessed"),
      masteryScore: z.number().check(z.gte(0), z.lte(1)),
      evidenceCount: int(1),
      scoredEvidenceCount: int(1),
      lastEvidenceAt: z.iso.datetime()
    })
  ])
  .check(
    z.refine(
      (value) =>
        value.state !== "assessed" ||
        value.scoredEvidenceCount <= value.evidenceCount,
      {
        message: "scoredEvidenceCount cannot exceed evidenceCount",
        path: ["scoredEvidenceCount"]
      }
    )
  );

export const clientLearnerCourseSkillsSchema = z.strictObject({
  skills: z.array(skillProgress).check(z.maxLength(500))
});

const counts = { passedRequired: int(0), totalRequired: int(0) };
const courseProgress = z.strictObject({
  policyKey: z.literal("required-activity-passes"),
  policyVersion: z.literal(2),
  ...counts,
  percentage: z.nullable(int(0, 100)),
  allRequiredPassed: z.boolean(),
  nextLessonSlug: z.nullable(slug),
  lastActionAt: z.nullable(z.iso.datetime()),
  lessons: z
    .array(
      z.strictObject({
        slug,
        ...counts,
        requiredPassed: z.boolean(),
        activities: z
          .array(z.strictObject({ slug, passed: z.boolean() }))
          .check(z.maxLength(200))
      })
    )
    .check(z.maxLength(200))
});

export const clientLearnerLearningCourseSchema = z.strictObject({
  organization: z.strictObject({
    slug,
    name: z.string().check(z.minLength(1), z.maxLength(160))
  }),
  offering: z.strictObject({
    slug,
    name: z.string().check(z.minLength(1), z.maxLength(160))
  }),
  course: z.strictObject({
    slug,
    title: trimmedTitle,
    description: z.string().check(z.maxLength(5000)),
    lessons: z
      .array(
        z.strictObject({
          slug,
          title: trimmedTitle,
          summary: z.string().check(z.maxLength(5000)),
          chapter: z.optional(
            z.string().check(z.minLength(1), z.maxLength(80))
          ),
          durationMinutes: int(1, 1440)
        })
      )
      .check(z.minLength(1), z.maxLength(200))
  }),
  entry: z.strictObject({
    customerEntryPolicy: z.enum(["open", "closed"]),
    membershipStatus: z.enum([
      "none",
      "active",
      "invited",
      "suspended",
      "left"
    ]),
    enrollmentStatus: z.nullable(
      z.enum(["active", "completed", "withdrawn", "cancelled"])
    )
  }),
  progress: z.nullable(courseProgress)
});

export const clientOwnLearningListSchema = z.strictObject({
  courses: z.array(clientLearnerLearningCourseSchema).check(z.maxLength(100)),
  nextCursor: z.nullable(uuid)
});

const nullableAt = z.nullable(z.iso.datetime());
const nullableDay = z.nullable(z.iso.date());
const ownSkillFreshness = z
  .strictObject({
    policy: z.literal("skill-freshness@1"),
    state: z.enum(["unconfirmed", "confirmed", "fading", "forgotten"]),
    step: int(0, 6),
    dueOn: nullableDay,
    forgottenAfter: nullableDay
  })
  .check(
    z.refine(
      (value) =>
        (value.state === "unconfirmed") === (value.step === 0) &&
        (value.step === 0) === (value.dueOn === null) &&
        (value.dueOn === null) === (value.forgottenAfter === null)
    )
  );
const ownSkill = z
  .strictObject({
    skillKey: slug,
    masteryScore: z.nullable(z.number().check(z.gte(0), z.lte(1))),
    evidenceCount: int(1),
    scoredEvidenceCount: int(0),
    lastEvidenceAt: z.iso.datetime(),
    confirmations: int(0),
    firstConfirmedAt: nullableAt,
    lastConfirmedAt: nullableAt,
    confirmedDays: z.array(z.iso.date()).check(z.maxLength(30)),
    freshness: ownSkillFreshness
  })
  .check(
    z.refine((value) => value.scoredEvidenceCount <= value.evidenceCount, {
      path: ["scoredEvidenceCount"]
    }),
    z.refine(
      (value) =>
        (value.masteryScore === null) === (value.scoredEvidenceCount === 0),
      { path: ["masteryScore"] }
    ),
    z.refine((value) => value.confirmations <= value.evidenceCount, {
      path: ["confirmations"]
    }),
    z.refine(
      (value) =>
        (value.confirmations === 0) === (value.firstConfirmedAt === null) &&
        (value.confirmations === 0) === (value.lastConfirmedAt === null),
      { path: ["confirmations"] }
    ),
    z.refine(
      (value) =>
        (value.confirmations === 0) === (value.confirmedDays.length === 0) &&
        value.confirmedDays.length <= value.confirmations &&
        value.confirmedDays.every(
          (day, index) =>
            index === 0 || day > (value.confirmedDays[index - 1] ?? "")
        ),
      { path: ["confirmedDays"] }
    ),
    z.refine(
      (value) =>
        (value.confirmations === 0) ===
        (value.freshness.state === "unconfirmed"),
      { path: ["freshness"] }
    )
  );

export const clientOwnSkillsSchema = z.strictObject({
  skills: z.array(ownSkill).check(z.maxLength(2000))
});

// Feedback report (ADR-0085): validated in the dialog before it is sent.
const feedbackDetail = z
  .string()
  .check(z.trim(), z.minLength(1), z.maxLength(2000));

export const clientCreateFeedbackReportRequestSchema = z
  .strictObject({
    organizationSlug: slug,
    kind: z.enum(["problem", "unclear", "idea"]),
    text: z.string().check(z.trim(), z.minLength(10), z.maxLength(4000)),
    expected: z.optional(feedbackDetail),
    actual: z.optional(feedbackDetail),
    path: z.string().check(z.maxLength(300), z.regex(/^\/[A-Za-z0-9._~%/-]*$/)),
    device: z.optional(z.enum(["mobile", "desktop"]))
  })
  .check(
    z.refine(
      (report) =>
        report.kind === "problem" ||
        (report.expected === undefined && report.actual === undefined),
      { message: "Only problems have expected and actual.", path: ["kind"] }
    )
  );

export const clientCreateFeedbackReportResponseSchema = z.strictObject({
  id: uuid
});
const subscriptionPeriod = z.enum(["month", "days_90", "year"]);
const currency = z.string().check(z.regex(/^[A-Z]{3}$/));
const isoDateTime = z.iso.datetime();

export const clientPublicSubscriptionOffersSchema = z.object({
  offers: z.array(
    z.object({
      priceId: uuid,
      planSlug: slug,
      planName: z.string().check(z.trim(), z.minLength(1), z.maxLength(160)),
      amountMinor: int(1),
      currency,
      billingPeriod: subscriptionPeriod
    })
  )
});

export const clientOwnSubscriptionSchema = z.object({
  subscription: z.nullable(
    z.object({
      id: uuid,
      status: z.enum(["pending", "active", "past_due", "cancelled", "revoked"]),
      amountMinor: int(1),
      currency,
      billingPeriod: subscriptionPeriod,
      currentPeriodEnd: z.nullable(isoDateTime),
      cancelledAt: z.nullable(isoDateTime)
    })
  ),
  access: z.object({
    access: z.enum(["subscription", "manual", "trial", "none"]),
    until: z.nullable(isoDateTime),
    trialEndsAt: isoDateTime
  })
});

const referralPayoutStatus = z.enum(["requested", "paid", "rejected"]);

export const clientOwnReferralSchema = z.object({
  code: z.string().check(z.regex(/^[0-9a-f]{8}$/)),
  program: z.nullable(
    z.object({
      active: z.boolean(),
      commissionMinor: int(1),
      currency,
      maxPaidMonths: int(1, 120),
      holdDays: int(0, 90),
      minPayoutMinor: int(1)
    })
  ),
  stats: z.object({
    invited: int(0),
    paying: int(0),
    earnedMinor: z.int(),
    pendingMinor: z.int(),
    availableMinor: z.int(),
    withdrawnMinor: z.int()
  }),
  payouts: z.array(
    z.object({
      id: uuid,
      amountMinor: int(1),
      currency,
      status: referralPayoutStatus,
      note: z.nullable(z.string()),
      createdAt: isoDateTime,
      resolvedAt: z.nullable(isoDateTime)
    })
  )
});

export const clientOperatorReferralProgramSchema = z.object({
  program: z.nullable(
    z.object({
      active: z.boolean(),
      commissionMinor: int(1),
      currency,
      maxPaidMonths: int(1, 120),
      holdDays: int(0, 90),
      minPayoutMinor: int(1)
    })
  )
});

export const clientOperatorReferralPayoutsSchema = z.object({
  payouts: z.array(
    z.object({
      id: uuid,
      amountMinor: int(1),
      currency,
      status: referralPayoutStatus,
      note: z.nullable(z.string()),
      createdAt: isoDateTime,
      resolvedAt: z.nullable(isoDateTime),
      userId: uuid,
      details: z.string()
    })
  )
});

export const clientSubscriptionCheckoutSchema = z.object({
  paymentUrl: z.url({ protocol: /^https$/ })
});

export { SUBSCRIPTION_TERMS_VERSION } from "./subscription-terms";
export {
  CURRENT_LEGAL_DOCUMENT_VERSIONS,
  currentRegistrationConsents,
  type LegalDocument
} from "./legal-documents";
