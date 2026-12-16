/**
 * @vitest-environment node
 * Where the sign-up screening reaches the AI gateway, and when its model may be asked at all.
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import {
  signUpScreeningGatewayUrlOf,
  signUpScreeningSubjectOf,
} from "../sign-up-screening-gateway.rules.ts";
import { screeningModelModeOf } from "../sign-up-screening.rules.ts";

const PROMPT = { kind: "project", projectId: "project_screening" } as const;

describe("signUpScreeningGatewayUrlOf", () => {
  /** @scenario "The gateway is reached at the control plane's own address for it" */
  it("takes the internal address, then the public one, then the legacy one", () => {
    const urls = {
      internalUrl: "http://aigateway.internal:5563",
      publicUrl: "https://gateway.example.test",
      legacyUrl: "https://legacy.example.test",
    };

    expect(signUpScreeningGatewayUrlOf({ ...urls, isSaas: true })).toBe(urls.internalUrl);
    expect(signUpScreeningGatewayUrlOf({ ...urls, internalUrl: undefined, isSaas: true })).toBe(
      urls.publicUrl,
    );
    expect(
      signUpScreeningGatewayUrlOf({
        ...urls,
        internalUrl: undefined,
        publicUrl: undefined,
        isSaas: true,
      }),
    ).toBe(urls.legacyUrl);
  });

  it("falls back to the deployment's default gateway when none is set", () => {
    expect(signUpScreeningGatewayUrlOf({ isSaas: true })).toBe("https://gateway.langwatch.ai");
    expect(signUpScreeningGatewayUrlOf({ isSaas: false })).toBe("http://localhost:5563");
  });
});

describe("signUpScreeningSubjectOf", () => {
  it("asks about a company on the company key and every other door on the sign-up key", () => {
    expect(signUpScreeningSubjectOf({ door: "company" })).toBe("companies");
    for (const door of ["email", "social", "passkey", "existing"] as const) {
      expect(signUpScreeningSubjectOf({ door })).toBe("sign_ups");
    }
  });
});

describe("screeningModelModeOf", () => {
  describe("when the sign-up screening gateway key is not set", () => {
    /** @scenario "Without the sign-up screening gateway key the decision model is off" */
    it("keeps the model off whatever its switch says", () => {
      expect(
        screeningModelModeOf({
          setting: "enforce",
          isSaas: true,
          promptProject: PROMPT,
          hasSignUpKey: false,
        }),
      ).toBe("off");
    });
  });

  describe("when the key is set", () => {
    it("follows the switch", () => {
      expect(
        screeningModelModeOf({
          setting: "enforce",
          isSaas: true,
          promptProject: PROMPT,
          hasSignUpKey: true,
        }),
      ).toBe("enforce");
    });
  });
});
