/**
 * @vitest-environment jsdom
 * Where a device-code request came from, shown before anything is approved.
 * Spec: specs/ai-governance/cli-onboarding/device-approval-requester.feature
 */

import { nowInstant } from "@langwatch/time";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliDeviceCodeLookup } from "../../../model/api-key-host.ts";
import { renderWithApiKeyHost } from "../../../testing.tsx";
import CliAuthScreen from "../cli-auth-screen.tsx";
import { resetCliAuthState } from "./support/cli-auth-doubles.tsx";
import { hostFor } from "./support/cli-auth-fixtures.ts";

vi.mock("../../../behavior/use-grantable-permissions.ts", async () =>
  (await import("./support/cli-auth-doubles.tsx")).grantablePermissionsModule(),
);
vi.mock("../../../behavior/api-key-api.ts", async () =>
  (await import("./support/cli-auth-doubles.tsx")).apiKeyApiModule(),
);
vi.mock("@langwatch/trace-client", async () =>
  (await import("./support/cli-auth-doubles.tsx")).traceClientModule(),
);
vi.mock("@langwatch/design-system/scope-chip-picker", async () =>
  (await import("./support/cli-auth-doubles.tsx")).scopeChipPickerModule(),
);

beforeEach(() => {
  resetCliAuthState();
});

afterEach(() => cleanup());

function pendingLookup(
  overrides: Partial<Extract<CliDeviceCodeLookup, { outcome: "pending" }>> = {},
): CliDeviceCodeLookup {
  return {
    outcome: "pending",
    userCode: "WDJB-MJHT",
    status: "pending",
    expiresAt: nowInstant().epochMilliseconds + 13 * 60_000,
    credentialType: "device_session",
    management: false,
    client: null,
    multiOrganization: false,
    createdAt: nowInstant().epochMilliseconds - 2 * 60_000,
    requesterAddress: "203.0.113.7",
    requesterCountry: "NL",
    ...overrides,
  };
}

describe("given a pending device code requested from somewhere", () => {
  describe("when the page renders", () => {
    /** @scenario the page shows the address, the country and how long ago the code was requested */
    it("shows the address, the country, how long ago, and to deny a code someone sent", async () => {
      renderWithApiKeyHost(<CliAuthScreen />, hostFor({ lookup: pendingLookup() }));

      expect(
        await screen.findByText("Only continue if you started this yourself"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("cli-auth-requested-from")).toHaveTextContent(
        "Requested from 203.0.113.7, Netherlands, 2 minutes ago.",
      );
      expect(
        screen.getByText("If someone sent you this link or code, deny it."),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("cli-auth-claimed-client")).toBeNull();
    });

    /** @scenario the page says an unknown address when none was recorded */
    it("says an unknown address when the request had none", async () => {
      renderWithApiKeyHost(
        <CliAuthScreen />,
        hostFor({
          lookup: pendingLookup({
            createdAt: nowInstant().epochMilliseconds,
            requesterAddress: null,
            requesterCountry: null,
          }),
        }),
      );

      expect(await screen.findByTestId("cli-auth-requested-from")).toHaveTextContent(
        "Requested from an unknown address, just now.",
      );
    });
  });

  describe("when the request names Laze", () => {
    /** @scenario an app name is shown as what the request claims, next to where it came from */
    it("says the request claims to be Laze, next to where it came from", async () => {
      renderWithApiKeyHost(
        <CliAuthScreen />,
        hostFor({ lookup: pendingLookup({ credentialType: "project_api_key", client: "laze" }) }),
      );

      expect(await screen.findByTestId("cli-auth-claimed-client")).toHaveTextContent(
        "The request says it comes from Laze. LangWatch cannot confirm which app sent it.",
      );
      expect(screen.getByTestId("cli-auth-requested-from")).toBeInTheDocument();
    });
  });

  describe("when the person denies it", () => {
    /** @scenario the requester notice is gone once the request is denied */
    it("takes the requester notice away", async () => {
      const user = userEvent.setup();
      const host = hostFor({ lookup: pendingLookup() });
      renderWithApiKeyHost(<CliAuthScreen />, host);
      await user.click(await screen.findByRole("button", { name: "Deny" }));

      await waitFor(() => expect(host.denials).toEqual(["WDJB-MJHT"]));
      expect(await screen.findByText("Authorization denied")).toBeInTheDocument();
      expect(screen.queryByTestId("cli-auth-requested-from")).toBeNull();
    });
  });
});
