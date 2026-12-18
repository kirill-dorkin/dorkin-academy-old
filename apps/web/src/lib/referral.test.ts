import { describe, expect, it } from "vitest";

import { formatSom, isReferralCode, referralLink } from "./referral";

describe("referral helpers", () => {
  it("accepts only eight lowercase hex characters as a code", () => {
    expect(isReferralCode("0a1b2c3d")).toBe(true);
    expect(isReferralCode("0A1B2C3D")).toBe(false);
    expect(isReferralCode("0a1b2c3")).toBe(false);
    expect(isReferralCode(null)).toBe(false);
  });

  it("builds the shared link on the home page", () => {
    expect(referralLink("https://www.dorkin.academy", "0a1b2c3d")).toBe(
      "https://www.dorkin.academy/?ref=0a1b2c3d"
    );
  });

  it("shows whole som from tyiyn", () => {
    expect(formatSom(50000)).toMatch(/^500\s+сом$/);
  });
});
