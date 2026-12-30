/**
 * @vitest-environment node
 * The contract's refusals: each is a handled error with the stable code and status a caller
 * acts on (ADR-209).
 */
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import {
  AccountNotSuspendedError,
  AccountSuspensionDecisionChangedError,
  AccountSuspensionDecisionExpiredError,
  AccountSuspensionLiftUnfinishedError,
  AccountSuspensionOperatorRefusedError,
  AccountSuspensionSelfRefusedError,
  AccountSuspensionUserNotFoundError,
} from "../account-suspension.errors.ts";

describe("given the account-suspension refusals", () => {
  it.each([
    [new AccountSuspensionOperatorRefusedError(), "account_suspension_operator_refused", 403],
    [new AccountSuspensionSelfRefusedError(), "account_suspension_self_refused", 403],
    [new AccountSuspensionUserNotFoundError(), "account_suspension_user_not_found", 404],
    [new AccountNotSuspendedError(), "account_not_suspended", 409],
    [new AccountSuspensionLiftUnfinishedError(), "account_suspension_lift_unfinished", 409],
    [new AccountSuspensionDecisionChangedError(), "account_suspension_decision_changed", 409],
    [new AccountSuspensionDecisionExpiredError(), "account_suspension_decision_expired", 400],
  ])("answers %o with its code and status", (error, code, httpStatus) => {
    expect(HandledError.isHandled(error)).toBe(true);
    expect(error).toMatchObject({ code, httpStatus });
  });
});
