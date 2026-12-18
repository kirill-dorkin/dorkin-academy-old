import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { browserApiRequest } from "../../lib/public-api";
import { REFERRAL_STORAGE_KEY } from "../../lib/referral";
import { json } from "../../test/fixtures";
import { ReferralCapture } from "./referral-capture";

vi.mock("../../lib/public-api", () => ({ browserApiRequest: vi.fn() }));
const api = vi.mocked(browserApiRequest);

beforeEach(() => {
  api.mockReset();
  window.localStorage.clear();
  window.history.pushState({}, "", "/?ref=0a1b2c3d");
});
afterEach(() => {
  window.history.pushState({}, "", "/");
});

describe("ReferralCapture", () => {
  it("remembers the code and forgets it once the API has settled it", async () => {
    api.mockResolvedValue(json(200, { result: "attached" }));
    render(<ReferralCapture />);
    await waitFor(() => {
      expect(api).toHaveBeenCalledOnce();
    });
    expect(api.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ code: "0a1b2c3d" })
    );
    await waitFor(() => {
      expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBeNull();
    });
  });

  it("keeps the code while signed out and while the program is off", async () => {
    api.mockResolvedValue(json(401, {}));
    const first = render(<ReferralCapture />);
    await waitFor(() => {
      expect(api).toHaveBeenCalledOnce();
    });
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe("0a1b2c3d");
    first.unmount();

    api.mockResolvedValue(json(200, { result: "program_off" }));
    render(<ReferralCapture />);
    await waitFor(() => {
      expect(api).toHaveBeenCalledTimes(2);
    });
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe("0a1b2c3d");
  });

  it("ignores a malformed code", async () => {
    window.history.pushState({}, "", "/?ref=nope");
    render(<ReferralCapture />);
    await Promise.resolve();
    expect(api).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(REFERRAL_STORAGE_KEY)).toBeNull();
  });
});
