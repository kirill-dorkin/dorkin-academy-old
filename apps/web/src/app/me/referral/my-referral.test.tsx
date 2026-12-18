import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { browserApiRequest } from "../../../lib/public-api";
import { HOME_ORGANIZATION_SLUG } from "../../../lib/public-learning-routes";
import { json } from "../../../test/fixtures";
import { MyReferral } from "./my-referral";

vi.mock("../../../lib/public-api", () => ({ browserApiRequest: vi.fn() }));
const api = vi.mocked(browserApiRequest);
const path = `/v1/me/referral/${HOME_ORGANIZATION_SLUG}`;

const cabinet = (availableMinor: number) => ({
  code: "0a1b2c3d",
  program: {
    active: true,
    commissionMinor: 50000,
    currency: "KGS",
    maxPaidMonths: 12,
    holdDays: 14,
    minPayoutMinor: 100000
  },
  stats: {
    invited: 3,
    paying: 2,
    earnedMinor: 100000,
    pendingMinor: 0,
    availableMinor,
    withdrawnMinor: 0
  },
  payouts: []
});

beforeEach(() => {
  api.mockReset();
});

describe("MyReferral", () => {
  it("shows the link and balance and sends a withdrawal in tyiyn", async () => {
    api.mockImplementation((p, init) => {
      if (p === path) return Promise.resolve(json(200, cabinet(150000)));
      if (p === `${path}/payouts` && init?.method === "POST")
        return Promise.resolve(json(201, {}));
      return Promise.reject(new Error(`Unexpected ${p}`));
    });
    render(<MyReferral />);
    expect(await screen.findByDisplayValue(/\/\?ref=0a1b2c3d$/)).toBeVisible();
    expect(screen.getByText(/Можно вывести: 1\s?500 сом/)).toBeVisible();

    await userEvent.type(screen.getByLabelText("Сумма, сом"), "1200");
    await userEvent.type(
      screen.getByLabelText(/Куда перевести/),
      "Айбек, +996 700 000 000"
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Запросить вывод" })
    );
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith(
        `${path}/payouts`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            amountMinor: 120000,
            details: "Айбек, +996 700 000 000"
          })
        })
      );
    });
  });

  it("does not offer withdrawal below the minimum", async () => {
    api.mockResolvedValue(json(200, cabinet(50000)));
    render(<MyReferral />);
    expect(
      await screen.findByRole("button", { name: "Запросить вывод" })
    ).toBeDisabled();
  });
});
