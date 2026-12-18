"use client";
import { useEffect } from "react";

import { browserApiRequest } from "../../lib/public-api";
import { HOME_ORGANIZATION_SLUG } from "../../lib/public-learning-routes";
import {
  FINAL_ATTACH_RESULTS,
  REFERRAL_STORAGE_KEY,
  isReferralCode
} from "../../lib/referral";

/**
 * Remembers `?ref=` from the first visit (first touch wins) and, once the visitor is signed in,
 * tells the API who invited them. Renders nothing; failures are silent and retried on the next
 * page load.
 */
export function ReferralCapture() {
  useEffect(() => {
    let stored: string | null = null;
    try {
      const fromUrl = new URLSearchParams(window.location.search).get("ref");
      stored = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
      if (stored === null && isReferralCode(fromUrl)) {
        window.localStorage.setItem(REFERRAL_STORAGE_KEY, fromUrl);
        stored = fromUrl;
      }
    } catch {
      return;
    }
    if (!isReferralCode(stored)) return;
    const code = stored;
    void (async () => {
      try {
        const response = await browserApiRequest(
          `/v1/me/referral/${HOME_ORGANIZATION_SLUG}/attach`,
          { method: "POST", body: JSON.stringify({ code }) }
        );
        if (!response.ok) return;
        const body = (await response.json()) as { result?: unknown };
        if (
          typeof body.result === "string" &&
          FINAL_ATTACH_RESULTS.has(body.result)
        )
          window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
      } catch {
        // Offline or blocked storage: try again on the next page.
      }
    })();
  }, []);
  return null;
}
