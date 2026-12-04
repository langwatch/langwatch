import {
  FrontDoorRateLimitedError,
  SignUpChallengeFailedError,
  SignUpChallengeUnavailableError,
} from "@langwatch/auth-contract";
import { DisposableEmailRefusedError } from "@langwatch/organization-contract";
import { EmailAlreadyRegisteredError } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { blockedSignUpReasonOf, blockedSignUpReasonWords } from "../blocked-sign-up.rules.ts";

describe("blockedSignUpReasonOf()", () => {
  /** @scenario "A refused sign-up is announced on the signups channel" */
  it.each([
    ["a throwaway domain", new DisposableEmailRefusedError(), "throwaway_email"],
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
    ["a challenge Cloudflare could not check", new SignUpChallengeUnavailableError()],
    ["an unexpected failure", new Error("database down")],
  ])("does not count %s as abuse", (_, error) => {
    expect(blockedSignUpReasonOf(error)).toBe("not_abuse");
  });
});

describe("blockedSignUpReasonWords()", () => {
  it("says each reason in words a person reads on the card", () => {
    expect(blockedSignUpReasonWords("throwaway_email")).toBe("Throwaway email domain");
    expect(blockedSignUpReasonWords("caller_rate_limited")).toBe(
      "Too many sign-ups from one network",
    );
  });
});
