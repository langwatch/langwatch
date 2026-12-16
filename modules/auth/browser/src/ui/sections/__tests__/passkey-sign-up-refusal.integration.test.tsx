/**
 * @vitest-environment jsdom
 * A passkey sign-up the server refuses shows the refusal's own words, not the passkey-failure copy.
 * Spec: specs/auth/sign-up-disposable-email.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { addPasskeyMock } = vi.hoisted(() => ({ addPasskeyMock: vi.fn() }));

vi.mock("../../../behavior/auth-client.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof authClientModule>();
  return {
    ...actual,
    authClient: { passkey: { addPasskey: addPasskeyMock } },
    navigate: vi.fn(),
  };
});

import type * as authClientModule from "../../../behavior/auth-client.tsx";
import { endPasskeyCeremony } from "../../../behavior/passkey-ceremony.store.ts";
import { HandledErrorAlert } from "../../elements/handled-error-alert.tsx";
import { PasskeySignUpButton } from "../passkey-sign-up-button.tsx";

/** The button wired to the alert exactly as the sign-up form wires them. */
function SignUpWithPasskey() {
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <HandledErrorAlert error={error} fallbackTitle="Could not create a passkey" />
      <PasskeySignUpButton
        email="sam@mailinator.com"
        addressProof="proof"
        callbackUrl="/"
        onError={setError}
      />
    </>
  );
}

/** The passkey-failure copy a policy refusal must never fall back to. */
const PASSKEY_FAULT = "We couldn't use that passkey";

const refuseWith = async ({ code }: { code: string }) => {
  addPasskeyMock.mockResolvedValue({ data: null, error: { status: 403, code } });
  const user = userEvent.setup();
  renderWithDesignSystem(<SignUpWithPasskey />);
  await user.click(await screen.findByTestId("passkey-sign-up"));
};

afterEach(() => {
  cleanup();
  endPasskeyCeremony();
  addPasskeyMock.mockReset();
});

describe("PasskeySignUpButton", () => {
  describe("when the sign-up policy refuses a disposable address", () => {
    /** @scenario "A passkey sign-up from a disposable address shows the refusal, not a passkey fault" */
    it("shows the permanent-address copy and not the passkey-failure copy", async () => {
      await refuseWith({ code: "auth_sign_up_disposable_email" });

      expect(await screen.findByText("Please use a permanent email address")).toBeTruthy();
      expect(screen.queryByText(PASSKEY_FAULT)).toBeNull();
    });
  });

  describe("when the installation restricts who may sign up", () => {
    it("shows the restriction's copy and not the passkey-failure copy", async () => {
      await refuseWith({ code: "auth_sign_up_restricted" });

      expect(await screen.findByText("Sign-up on this installation is by invitation")).toBeTruthy();
      expect(screen.queryByText(PASSKEY_FAULT)).toBeNull();
    });
  });
});
