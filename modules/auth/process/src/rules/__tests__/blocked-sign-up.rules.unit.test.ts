import {
  FrontDoorRateLimitedError,
  SignUpChallengeFailedError,
  SignUpChallengeUnavailableError,
} from "@langwatch/auth-contract";
import { DisposableEmailRefusedError } from "@langwatch/organization-contract";
import { EmailAlreadyRegisteredError } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { blockedSignUpReasonOf } from "../blocked-sign-up.rules.ts";

describe("blockedSignUpReasonOf()", () => {
  it.each([
    [
      "a failed human check",
      new SignUpChallengeFailedError({ reason: "failed" }),
      "challenge_failed",
    ],
    [
      "a missing human check",
      new SignUpChallengeFailedError({ reason: "missing" }),
      "challenge_failed",
    ],
    [
      "the address's own budget",
      new FrontDoorRateLimitedError("Too many signup attempts. Please try again later."),
      "address_rate_limited",
    ],
  ] as const)("names %s as abuse", (_, error, reason) => {
    expect(blockedSignUpReasonOf(error)).toBe(reason);
  });

  it.each([
    ["a registered address", new EmailAlreadyRegisteredError()],
    ["a throwaway or banned domain, which organization records", new DisposableEmailRefusedError()],
    ["a challenge Cloudflare could not check", new SignUpChallengeUnavailableError()],
    ["an unexpected failure", new Error("database down")],
  ])("does not record %s as auth's own", (_, error) => {
    expect(blockedSignUpReasonOf(error)).toBe("not_abuse");
  });
});
