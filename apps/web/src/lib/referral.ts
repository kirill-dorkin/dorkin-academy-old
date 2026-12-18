/** ADR-0088: the invite code a visitor arrived with, kept until the account can claim it. */
export const REFERRAL_STORAGE_KEY = "platform.referral.v1";

const CODE = /^[0-9a-f]{8}$/;

export const isReferralCode = (value: unknown): value is string =>
  typeof value === "string" && CODE.test(value);

/** The link a learner shares: the home page with their code (first touch is kept by the site). */
export function referralLink(origin: string, code: string): string {
  return `${origin}/?ref=${code}`;
}

/** Answers after which the stored code is no longer needed; `program_off` keeps it for later. */
export const FINAL_ATTACH_RESULTS: ReadonlySet<string> = new Set([
  "attached",
  "already_attached",
  "invalid_code",
  "self_referral",
  "already_paying"
]);

/** Whole units of a currency, «500 сом»: minor units are hundredths. */
export function formatSom(amountMinor: number): string {
  return `${new Intl.NumberFormat("ru-RU").format(Math.round(amountMinor / 100))} сом`;
}
